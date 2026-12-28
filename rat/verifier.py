"""Deterministic v0 raw-evidence verifier for rat.

Never trusts an agent's self-report. Checks:
  (a) Claimed tests were actually executed and passed in raw stdout/stderr (no failures/errors).
      "Raw" means what the agent did not write: its reply is taken out of stream-JSON stdout first.
  (b) Claimed file paths actually appear in the git diff.
  (c) Numbers cited in reported_claims appear verbatim in the raw logs or in the prompt the agent was sent.
  (d) Optional project check: a command rat runs itself after a build turn (`/check`), so the verdict
      rests on evidence RAT produced, not only on what the agent printed.
"""
from __future__ import annotations

import json
import re
import signal
import subprocess
import threading
import time
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Literal

from rat import lifeline
from rat.jsonio import jsonl_lines
from rat.adapters.base import AgentResult
from rat.ledger import DIFF_FILE_RE

VerdictStatus = Literal["verified", "low", "rejected"]

# "tests pass", "all tests are passing", "the test suite passes", "tests now pass", "all specs pass"; only a few plain
# words may stand between, so "tests are not passing" is no claim.
_TEST_CLAIM_RE = re.compile(
    r"\b((?:tests?|test\s+suite|specs?|pytest)\s+(?:(?:are|is|now|all|still)\s+){0,3}pass\w*)\b", re.IGNORECASE
)
# Test-runner summary lines only (pytest "3 passed", unittest "OK"); bare words in prose do not count.
# go test ("ok  pkg 0.01s", "PASS"), bun test (" 3 pass"), node --test ("# pass 3"), mocha ("3 passing"),
# rspec ("3 examples, 0 failures"), phpunit ("FAILURES!"), Maven ("Tests run: 5, Failures: 0, Errors: 0"), minitest,
# dotnet test ("Passed!  - Failed: 0") and XCTest ("Executed 5 tests, with 0 failures") summaries count too.
_TEST_PASS_RAW_RE = re.compile(
    r"\b\d+\s+passed\b|^OK(?:\s+\(.*\))?\s*$"
    r"|^ok\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))|^PASS\s*$|^\s*\d+\s+pass\s*$|^# pass \d+\s*$"
    r"|^\s*\d+\s+passing\b|\b\d+\s+examples?,\s+0\s+failures\b"
    # Maven/Surefire, minitest, dotnet test, XCTest
    r"|\bTests run:\s*[1-9]\d*,\s*Failures:\s*0,\s*Errors:\s*0\b|\b\d+\s+runs?,\s+\d+\s+assertions?,\s+0\s+failures,\s+0\s+errors\b"
    r"|^\s*Passed!\s+-\s+Failed:\s*0\b|\bExecuted\s+[1-9]\d*\s+tests?,\s+with\s+0\s+failures\b",
    re.MULTILINE,
)
_TEST_FAIL_RAW_RE = re.compile(
    r"\b[1-9]\d*\s+(?:failed|errors?)\b|^FAILED\b|^FAIL:|^ERROR:|^=+ (?:FAILURES|ERRORS) =+|^AssertionError\b"
    r"|^--- FAIL:|^FAIL(?:\s|$)|^\s*[1-9]\d*\s+fail\s*$|^# fail [1-9]\d*\s*$"
    r"|^\s*[1-9]\d*\s+failing\b|\b\d+\s+examples?,\s+[1-9]\d*\s+failures?\b|^(?:FAILURES|ERRORS)!\s*$"
    r"|\bTests run:\s*\d+,\s*Failures:\s*(?:[1-9]\d*,\s*Errors:\s*\d+|0,\s*Errors:\s*[1-9])"
    r"|\b\d+\s+runs?,\s+\d+\s+assertions?,\s+(?:[1-9]\d*\s+failures,\s+\d+|0\s+failures,\s+[1-9]\d*)\s+errors\b"
    r"|^\s*Failed!\s+-\s+Failed:\s*[1-9]|\bExecuted\s+\d+\s+tests?,\s+with\s+[1-9]\d*\s+failures?\b",
    re.MULTILINE,
)

_AUTOFIX_DONE_RE = re.compile(r"\(\d+ fixed, 0 remaining\)")


def last_test_outcome(evidence: str) -> Literal["pass", "fail"] | None:
    """Outcome of the last test run in the log: the last line with a pass or fail marker decides.

    An agent often runs the tests, fixes the failure and runs them again in one turn; only the final run counts.
    A summary line with both ("1 failed, 3 passed") is a failure.
    """
    outcome: Literal["pass", "fail"] | None = None
    for line in evidence.splitlines():
        if _AUTOFIX_DONE_RE.search(line):  # "Found 3 errors (3 fixed, 0 remaining)." is a clean lint fix
            continue
        if _TEST_FAIL_RAW_RE.search(line):
            outcome = "fail"
        elif _TEST_PASS_RAW_RE.search(line):
            outcome = "pass"
    return outcome


_FILE_REF_RE = re.compile(
    r"\b([A-Za-z0-9_./-]+\.(?:py|md|json|yaml|yml|toml|txt|sh|js|jsx|mjs|cjs|ts|tsx|go|rs|java|kt|swift|rb|php"
    r"|c|h|cc|cpp|hpp|cs|css|scss|html|vue|svelte|sql|lua|xml|ini|cfg|conf|gradle|kts|dart|scala|ex|exs|tf|proto"
    r"|graphql)|(?<![\w.-])(?:[\w./-]*/)?(?:Dockerfile|Makefile|Gemfile|Procfile))\b"
)
# Product names that look like file names ("Next.js"): a claim about them is not about a file.
_NOT_FILES = frozenset({"node.js", "next.js", "nuxt.js", "vue.js", "react.js", "express.js", "three.js", "d3.js",
                        "chart.js", "ember.js", "backbone.js", "angular.js"})
_FILE_EDIT_CLAIM_RE = re.compile(
    r"\b(edit(?:ed|ing)?|modif(?:ied|y)|updat(?:ed|e)|wrot?e|creat(?:ed|e)|chang(?:ed|e)|"
    r"fix(?:ed)?|patch(?:ed)?|delet(?:ed|e)|remov(?:ed|e)|sav(?:ed|e)|added|implemented\s+in|"
    r"renamed|rewr(?:ote|itten)|refactored|moved|overwr(?:ote|itten)|inserted|appended)\b",
    re.IGNORECASE,
)
# a full stop that ends a sentence ("moved 120.") still ends the number; "1.2.3" and "x.py" do not
# "19,344" is one number (thousands separators), found in a log as "19,344" or "19344"; "#111110" is a color, not a number
_NUMBER_RE = re.compile(
    r"(?<![A-Za-z0-9_./#-])(\d{1,3}(?:,\d{3})+(?![\d])|\d+(?:\.\d+)?)(?![A-Za-z0-9_/-]|\.[A-Za-z0-9_/-])"
)

# dates, times and percents are read off a screen or a calendar, not off a tool log: not checked as numbers
_SOFT_NUMBER_RE = re.compile(
    r"\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T ]\d{1,2}:\d{2}(?::\d{2})?)?"  # 2026-03-11, 2026-03-11 14:05
    r"|\b\d{1,2}:\d{2}(?::\d{2})?\b"  # 14:05
    r"|\b(?:19|20)\d{2}\b"  # a year
    r"|\d+(?:\.\d+)?\s?%"  # 100%, 61.5 %
    r"|(?:\b(?:about|around|roughly|approximately|approx\.?|nearly|almost)\s+|~\s?)\d[\d,]*(?:\.\d+)?"  # estimates
)

_LIST_MARKER_RE = re.compile(r"^\s*\d+[.)]\s+")  # "1. Read the loader": the item number is not a claim

_FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
_EDIT_VERB = r"(?:edit|modif|updat|chang|touch|creat|delet|remov|writ|wrot|sav|patch|fix)"
# "I did not modify x.py", "No changes were made to x.py": a statement of what was left alone.
# "Editing x.md was blocked, so I could not add it", "x.py is not in the diff": the edit did not happen.
_NEGATED_EDIT_RE = re.compile(rf"(?:\bnot\b|n't\b|\bnever\b|\bwithout\b)[^.;]{{0,40}}?\b{_EDIT_VERB}|\bno\s+(?:changes?|edits?)\b"
                              r"|\b(?:blocked|denied|refused|unable\s+to|could\s+not|couldn't|cannot|can't)\b"
                              r"|\bnot\s+in\s+the\s+diff\b",
                              re.IGNORECASE)
# "Want me to run pytest to confirm the test passes?": an offer or a question asserts nothing.
_QUESTION_RE = re.compile(r"\?[\s*_`)\]]*$")
# Lines that assert nothing done: the ladder's ESCALATE / SELF_VERIFY protocol, and plans ("I'll set X in y.py").
_NOT_A_CLAIM_RE = re.compile(r"^\W*(?:ESCALATE|SELF_VERIFY)\s*:|\bI(?:'ll|\u2019ll|\s+will)\b")
# Advice to the user ("To fix it, update x.py", "You could edit x.py", "- Change app.py to ..."): nothing was claimed.
_ADVICE_RE = re.compile(
    r"^(?:[-*+]\s+|\d+[.)]\s+)?(?:(?:to|if)\b[^,]{0,80},\s*)?(?:then\s+|just\s+)?"
    r"(?:edit|modify|update|create|change|fix|patch|delete|remove|save|write|add|rename|move)\b"
    r"|\byou\s+(?:can|could|should|would|might|may|need\s+to|will\s+need\s+to|want\s+to)\b"
    r"|\b(?:I\s+)?(?:recommend|suggest)\b",
    re.IGNORECASE,
)


_NEGATION_LEAD_RE = re.compile(
    r"(?:\bnot\b|n't\b|\bnever\b|\bwithout\b|\bno\b|\bnothing\b|\bnone\b)[^,.;]{0,30}$",
    re.IGNORECASE,
)
_EXTERNAL_ACTION_CHECKS: tuple[tuple[str, re.Pattern[str], re.Pattern[str]], ...] = (
    (
        "git_action_no_evidence",
        re.compile(
            r"\b(?:committed|pushed|force-pushed|merged|rebased|tagged|cherry-picked|"
            r"opened\s+(?:a|the)\s+(?:pr|pull\s+request)|"
            r"created\s+(?:a|the)\s+(?:pr|pull\s+request|commit|tag|branch|release))\b",
            re.IGNORECASE,
        ),
        re.compile(
            r"\[[A-Za-z0-9_./-]+\s+[0-9a-f]{7,}\]|^\s*[0-9a-f]{7,}\.\.[0-9a-f]{7,}\s+\S+\s*->\s*\S+|"
            r"Merge made by|Successfully rebased|https://github\.com/\S+/pull/\d+|"
            r"\* \[new (?:branch|tag)\]",
            re.MULTILINE,
        ),
    ),
    (
        "ci_claim_no_evidence",
        re.compile(
            r"\b(?:ci|pipeline|workflow|github\s+actions?|checks?)\s+(?:(?:is|are|now|all|has|have)\s+){0,3}"
            r"(?:pass(?:ed|ing)?|green|succeed(?:ed|s)?|completed)\b",
            re.IGNORECASE,
        ),
        re.compile(
            r"\b(?:completed|conclusion)\W{1,6}success\b|\bAll checks have passed\b|\bworkflow.*passed\b",
            re.IGNORECASE,
        ),
    ),
    (
        "deploy_claim_no_evidence",
        re.compile(
            r"\b(?:deployed|released|published|shipped|rolled\s+out)\b",
            re.IGNORECASE,
        ),
        re.compile(
            r"\b(?:Successfully\s+(?:deployed|published|released)|Deployed\s+to|Published\s+\S+@|Released\s+v?\d)",
            re.IGNORECASE,
        ),
    ),
)


def _claim_lines(claims: list[str]) -> list[str]:
    """The reply's lines that can be claims: code shown in a fenced block is an example, not a statement."""
    out: list[str] = []
    fence = ""
    for c in claims:
        m = _FENCE_RE.match(c)
        if m:
            if not fence:
                fence = m.group(1)
            elif c.strip()[:1] == fence[0] and len(c.strip()) >= len(fence) and set(c.strip()) == {fence[0]}:
                fence = ""
            continue
        if not fence:
            out.append(c)
    return out


def last_line(text: str) -> str:
    return next((ln.strip() for ln in reversed(text.splitlines()) if ln.strip()), "")


@dataclass(frozen=True)
class CheckResult:
    """Outcome of the project check command, run by RAT in the turn's working directory."""

    cmd: str
    exit_code: int
    seconds: float
    tail: str  # last lines of combined stdout/stderr
    timed_out: bool = False
    failing: tuple[str, ...] = ()  # the failing tests named anywhere in the output, also above the tail

    @property
    def passed(self) -> bool:
        return self.exit_code == 0 and not self.timed_out

    @property
    def failing_tests(self) -> set[str]:
        return failing_lines(self.tail) | set(self.failing)

    @property
    def last_line(self) -> str:
        return last_line(self.tail)


# One failing test as pytest, unittest, go, cargo and vitest or jest print it.
_FAILING_RE = re.compile(r"^(?:(?:FAILED|ERROR) \S|(?:FAIL|ERROR): \S|--- FAIL: \S|test \S+ \.\.\. FAILED|[×✕] \S)")
# The ones no log line looks like. The others ("ERROR: no route") count only at the end, where pytest names its tests.
_FAILING_ANYWHERE_RE = re.compile(r"^(?:FAIL: \S|--- FAIL: \S|test \S+ \.\.\. FAILED|[×✕] \S)")
# node:test and other TAP. The number shifts when a test is added; a TODO or SKIP is no failure ("\\#" is part of a name).
_TAP_FAILING_RE = re.compile(r"^not ok \d+(?: -)? (?!.*\s#\s*(?:TODO|SKIP)\b)(\S.*)$", re.IGNORECASE)
# What a script runner says after any failure: it does not tell one failure from another.
_RUNNER_LINE_RE = re.compile(
    r'^(?:\$ |error: script "[^"]*" (?:exited with code|was terminated)|npm (?:ERR!|error)|ELIFECYCLE\b'
    r"|error Command failed with exit code|info Visit https://yarnpkg\.com|make(?:\[\d+\])?: \*\*\* )"
)
_TOOK_RE = re.compile(r"\s+\(?\d+(?:\.\d+)?\s?m?s\)?$")


def failing_lines(text: str, pattern: re.Pattern[str] = _FAILING_RE) -> set[str]:
    """The lines of a check's output that name a failing test, without the time it took or its TAP number."""
    found: set[str] = set()
    tap: Counter[str] = Counter()
    for ln in map(str.strip, text.splitlines()):
        if m := _TAP_FAILING_RE.match(ln):
            tap[m[1]] += 1  # TAP does not say the file, so two tests may share a name
            found.add(f"not ok - {m[1]}" + (f" ({tap[m[1]]})" if tap[m[1]] > 1 else ""))
        elif pattern.match(ln):
            found.add(_TOOK_RE.sub("", ln))
    return found


def telling_line(text: str) -> str:
    """The last line that says something about the failure itself; "" when only the script runner spoke."""
    return last_line("\n".join(ln for ln in text.splitlines() if not _RUNNER_LINE_RE.match(ln.strip())))


def failing_name(line: str) -> str:
    """The test that a line of `failing_lines` names, without the reason."""
    if line.startswith("not ok - "):
        return line.removeprefix("not ok - ")
    name = re.sub(r"^(?:FAILED |ERROR:? |FAIL: |--- FAIL: |test |[×✕] )", "", line)
    return re.sub(r" \.\.\. FAILED$|\s+-\s.*$", "", name)


def describe_exit(code: int) -> str:
    """Plain words for an agent CLI's exit code: "agent exited with code 2", "agent was killed (SIGKILL)"."""
    if code < 0:
        try:
            name = signal.Signals(-code).name
        except ValueError:
            name = f"signal {-code}"
        return f"agent was killed ({name})"
    if code == 130:
        return "agent was interrupted (exit 130)"
    return f"agent exited with code {code}"


@dataclass
class VerificationReport:
    status: VerdictStatus
    unsupported_claims: list[str] = field(default_factory=list)
    checks: dict[str, bool] = field(default_factory=dict)
    claims_checked: int = 0
    check: CheckResult | None = None
    exit_code: int = 0  # the agent CLI's exit code, so the summary can say why a run was rejected

    @property
    def summary(self) -> str:
        """Plain statement of what "status" does and does not prove."""
        if self.check is not None and not self.check.passed:
            how = "timed out" if self.check.timed_out else f"exit {self.check.exit_code}"
            return f"project check failed ({how}): {self.check.cmd}"
        if self.status == "rejected":
            if self.exit_code != 0:
                return f"rejected: {describe_exit(self.exit_code)}"
            return "rejected: a test claim is contradicted by the test output (/why)"
        if self.status == "low":
            return f"{len(self.unsupported_claims)} claim(s) not supported by evidence"
        return f"exit 0, {self.claims_checked} claim(s) matched evidence; correctness not independently verified"


def _extract_diff_files(diff_text: str) -> set[str]:
    files: set[str] = set()
    for m in DIFF_FILE_RE.finditer(diff_text):
        p = m.group(1).strip()
        if p and p != "/dev/null":
            files.add(p)
    return files


def _diff_body(diff_text: str) -> str:
    """The added and removed lines of a diff, without headers: what the agent's edit really wrote or replaced.
    Hunk headers are left out, so their line numbers cannot back a number; inside a hunk "--- x" is a removed "-- x"."""
    out: list[str] = []
    in_hunk = False
    for ln in diff_text.split("\n"):
        if ln.startswith("diff --git "):
            in_hunk = False
        elif ln.startswith("@@"):
            in_hunk = True
        elif in_hunk and ln[:1] in ("+", "-"):
            out.append(ln[1:])
    return "\n".join(out)


def _is_agent_text(ev: dict) -> bool:
    """Stream-JSON events that carry the agent's own words rather than tool results."""
    if ev.get("event") == "result" or ev.get("type") in ("result", "assistant", "stream_event"):
        return True  # agy and Claude final reply, Claude assistant turns and text deltas
    if "event" not in ev and "type" not in ev:
        return any(isinstance(ev.get(k), str) for k in ("result", "response", "text", "output"))  # one-object reply
    su = ev.get("step_update")
    return isinstance(su, dict) and su.get("step_type") == "agent_response"


def evidence_log(stdout: str, agent_name: str = "", agent_version: str = "") -> str:
    """stdout without the agent's own reply, so a claim cannot back itself up.

    Ollama CLI (`ollama run`) has no tool-calling loop, so all of its stdout is model-generated text and is dropped.
    `ollama-api` runs emit real tool-trace output from `rat/tool_loop.py` (separate from model prose) and are kept.
    Other plain-text lanes (e.g. codex) keep plain-text lines.
    A one-object JSON reply (agy or Claude without streaming) is all agent text and is dropped.
    """
    if agent_name == "ollama" and not agent_version.startswith("ollama-api"):
        return ""
    kept: list[str] = []
    for ln in jsonl_lines(stdout):
        s = ln.strip()
        if s.startswith("{"):
            try:
                ev = json.loads(s)
            except json.JSONDecodeError:
                ev = None
            if isinstance(ev, dict) and _is_agent_text(ev):
                continue
        kept.append(ln)
    return "\n".join(kept)


_NOT_IN_DIFF = re.compile(r"file_not_in_diff\((.+?)\): ")


def _in_files(fref: str, files: Iterable[str]) -> bool:
    return any(df == fref or df.endswith(("/" + fref, " " + fref)) or fref.endswith("/" + df) for df in files)


def count_whole_turn(report: VerificationReport, turn_diff: str) -> VerificationReport:
    """The report of a retry, whose text is about the whole turn: files that an earlier attempt changed back it too."""
    files = _extract_diff_files(turn_diff)
    left = [c for c in report.unsupported_claims if not ((m := _NOT_IN_DIFF.match(c)) and _in_files(m.group(1), files))]
    if len(left) == len(report.unsupported_claims):
        return report
    return replace(report, unsupported_claims=left, status="verified" if report.status == "low" and not left else report.status,
                   checks={**report.checks, "files_in_diff": not any(_NOT_IN_DIFF.match(c) for c in left)})


def verify_result(result: AgentResult, prompt: str = "") -> VerificationReport:
    """Verify an AgentResult against evidence the agent did not write: tool output, stderr and the git diff.

    `prompt` is what the agent was sent. Numbers in it count as evidence (the user or RAT supplied them), but it never
    proves a test claim. So do the lines the diff adds or removes: git wrote them, not the agent's reply.
    """
    evidence = f"{evidence_log(result.stdout, agent_name=result.agent_name, agent_version=result.agent_version)}\n{result.stderr}"
    action_ev = evidence.replace("\\n", "\n")
    number_log = f"{evidence}\n{prompt}\n{_diff_body(result.diff)}"
    diff_files = _extract_diff_files(result.diff)
    unsupported: list[str] = []

    tests_checked = True
    files_checked = True
    numbers_checked = True
    actions_checked = True

    last_run = last_test_outcome(evidence)
    has_raw_test_pass = last_run == "pass"
    has_raw_test_fail = last_run == "fail" or (result.exit_code != 0)

    for claim in _claim_lines(result.reported_claims):
        if _QUESTION_RE.search(claim) or _NOT_A_CLAIM_RE.search(claim):
            continue
        # (a) Test-pass claim check
        if _TEST_CLAIM_RE.search(claim):
            if has_raw_test_fail:
                tests_checked = False
                unsupported.append(f"test_claim_contradicted: {claim}")
            elif not has_raw_test_pass:
                unsupported.append(f"test_claim_no_evidence: {claim}")

        # (b) Claimed modified file paths must exist in git diff (ignore read-only explanations)
        if _FILE_EDIT_CLAIM_RE.search(claim) and not _NEGATED_EDIT_RE.search(claim) and not _ADVICE_RE.search(claim):
            for fref in _FILE_REF_RE.findall(claim):
                if fref.lower() in _NOT_FILES:
                    continue
                # A name with a space ("my notes.md") reaches here as its last word ("notes.md").
                if not _in_files(fref, diff_files):
                    files_checked = False
                    unsupported.append(f"file_not_in_diff({fref}): {claim}")

        # (c) Numbers in claim must appear in raw logs, unless they may come from a picture the user sent
        for num in () if "[IMAGE: " in prompt else _NUMBER_RE.findall(
                _SOFT_NUMBER_RE.sub(" ", _LIST_MARKER_RE.sub("", claim, count=1))):
            if not any(re.search(rf"(?<![0-9.]){re.escape(form)}(?!\d|\.\d)", number_log)
                       for form in dict.fromkeys((num, num.replace(",", "")))):
                numbers_checked = False
                unsupported.append(f"number_not_in_raw_log({num}): {claim}")

        # (d) Git, CI/CD, deploy, and release claims must match tool output in raw logs
        if not _ADVICE_RE.search(claim):
            for kind, claim_re, ev_re in _EXTERNAL_ACTION_CHECKS:
                if ev_re.search(action_ev):
                    continue
                if any(
                    not _NEGATION_LEAD_RE.search(claim[max(0, m.start() - 40):m.start()])
                    for m in claim_re.finditer(claim)
                ):
                    actions_checked = False
                    unsupported.append(f"{kind}: {claim}")

    if unsupported:
        status: VerdictStatus = "rejected" if (not tests_checked or result.exit_code != 0) else "low"
    elif result.exit_code != 0:
        status = "rejected"
    else:
        status = "verified"

    return VerificationReport(
        status=status,
        unsupported_claims=unsupported,
        claims_checked=len(_claim_lines(result.reported_claims)),
        exit_code=result.exit_code,
        checks={
            "tests_passed_in_raw": tests_checked,
            "files_in_diff": files_checked,
            "numbers_in_raw": numbers_checked,
            "external_actions_in_raw": actions_checked,
        },
    )


def run_check(cmd: str, workdir: Path, timeout: float = 300.0, tail_lines: int = 30,
              cancel_event: threading.Event | None = None) -> CheckResult:
    """Run the project check `cmd` through the shell in `workdir`; kill its process group on timeout or cancel."""
    t0 = time.perf_counter()
    proc = lifeline.popen(
        cmd,
        shell=True,
        cwd=str(workdir),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        start_new_session=True,
    )
    out, timed_out = lifeline.finish(proc, timeout, cancel_event)
    tail = "\n".join(out.splitlines()[-tail_lines:])
    return CheckResult(
        cmd=cmd,
        exit_code=proc.returncode if proc.returncode is not None else -1,
        seconds=round(time.perf_counter() - t0, 2),
        tail=tail,
        timed_out=timed_out,
        failing=tuple(sorted(failing_lines(out, _FAILING_ANYWHERE_RE))),
    )


def apply_check(report: VerificationReport, check: CheckResult) -> VerificationReport:
    """Fold the project check into the claim-based verdict and attach it to the report.

    A failed check rejects the turn whatever the agent claimed. A passing check upgrades "low" to
    "verified": RAT's own run outweighs unbacked claims, which stay in `unsupported_claims` for /why.
    It never upgrades "rejected": a non-zero exit or a contradicted test claim stands.
    """
    if not check.passed:
        status: VerdictStatus = "rejected"
    elif report.status == "low":
        status = "verified"
    else:
        status = report.status
    return replace(report, status=status, check=check)
