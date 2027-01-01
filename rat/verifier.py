"""Deterministic v0 raw-evidence verifier for rat.

Never trusts an agent's self-report. Checks:
  (a) Claimed tests were actually executed and passed in raw stdout/stderr (no failures/errors).
      "Raw" means what the agent did not write: its reply is taken out of stream-JSON stdout first.
  (b) Files that the reply says were changed actually appear in the git diff.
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
    r"|^ok\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))|^PASS\s*$|^\s*\d+\s+pass\s*$|^[#ℹ] pass [1-9]\d*\s*$"
    r"|^\s*\d+\s+passing\b|\b\d+\s+examples?,\s+0\s+failures\b"
    # Maven/Surefire, minitest, dotnet test, XCTest
    r"|\bTests run:\s*[1-9]\d*,\s*Failures:\s*0,\s*Errors:\s*0\b|\b\d+\s+runs?,\s+\d+\s+assertions?,\s+0\s+failures,\s+0\s+errors\b"
    r"|^\s*Passed!\s+-\s+Failed:\s*0\b|\bExecuted\s+[1-9]\d*\s+tests?,\s+with\s+0\s+failures\b",
    re.MULTILINE,
)
_TEST_FAIL_RAW_RE = re.compile(
    r"\b[1-9]\d*\s+(?:failed|errors?)\b|^FAILED\b|^FAIL:|^ERROR:|^=+ (?:FAILURES|ERRORS) =+|^AssertionError\b"
    r"|^--- FAIL:|^FAIL(?:\s|$)|^\s*[1-9]\d*\s+fail\s*$|^[#ℹ] fail [1-9]\d*\s*$"
    r"|^\s*[1-9]\d*\s+failing\b|\b\d+\s+examples?,\s+[1-9]\d*\s+failures?\b|^(?:FAILURES|ERRORS)!\s*$"
    r"|\bTests run:\s*\d+,\s*Failures:\s*(?:[1-9]\d*,\s*Errors:\s*\d+|0,\s*Errors:\s*[1-9])"
    r"|\b\d+\s+runs?,\s+\d+\s+assertions?,\s+(?:[1-9]\d*\s+failures,\s+\d+|0\s+failures,\s+[1-9]\d*)\s+errors\b"
    r"|^\s*Failed!\s+-\s+Failed:\s*[1-9]|\bExecuted\s+\d+\s+tests?,\s+with\s+[1-9]\d*\s+failures?\b",
    re.MULTILINE,
)

# A runner's own count of failures. "FAIL x" may also come from a script that is meant to fail, or a file that was read.
_FAIL_COUNT_RE = re.compile(r"\b[1-9]\d*\s+(?:failed|failing|errors?)\b|^\s*[1-9]\d*\s+fail\s*$|^[#ℹ] fail [1-9]|"
                            r"\b(?:Failures|Failed|Errors):\s*[1-9]|\b[1-9]\d*\s+failures?\b|^--- FAIL:|^FAIL\s+\S+\s+[\d.]+s\s*$|^(?:FAILURES|ERRORS)!|"
                            r"^FAILED \((?:failures|errors)=[1-9]", re.MULTILINE)

_AUTOFIX_DONE_RE = re.compile(r"\(\d+ fixed, 0 remaining\)")


def last_test_outcome(evidence: str) -> Literal["pass", "fail"] | None:
    """Outcome of the last test run in the log: the last line with a pass or fail marker decides.

    An agent often runs the tests, fixes the failure and runs them again in one turn; only the final run counts.
    A summary line with both ("1 failed, 3 passed") is a failure.
    """
    return _last_test_run(evidence)[0]


def _last_test_run(evidence: str) -> tuple[Literal["pass", "fail"] | None, bool]:
    """`last_test_outcome`, and whether a failure is one that a test runner counted."""
    outcome: Literal["pass", "fail"] | None = None
    counted = False
    for line in evidence.splitlines():
        if _AUTOFIX_DONE_RE.search(line):  # "Found 3 errors (3 fixed, 0 remaining)." is a clean lint fix
            continue
        if _TEST_FAIL_RAW_RE.search(line):
            outcome, counted = "fail", bool(_FAIL_COUNT_RE.search(line))
        elif _TEST_PASS_RAW_RE.search(line):
            outcome = "pass"
    return outcome, outcome == "fail" and counted


_FILE_REF_RE = re.compile(
    r"\b([A-Za-z0-9_./-]+\.(?:py|md|json|yaml|yml|toml|txt|sh|js|jsx|mjs|cjs|ts|tsx|go|rs|java|kt|swift|rb|php"
    r"|c|h|cc|cpp|hpp|cs|css|scss|html|vue|svelte|sql|lua|xml|ini|cfg|conf|gradle|kts|dart|scala|ex|exs|tf|proto"
    r"|graphql)|(?<![\w.-])(?:[\w./-]*/)?(?:Dockerfile|Makefile|Gemfile|Procfile))\b"
)
# Product names that look like file names ("Next.js"): a claim about them is not about a file.
_NOT_FILES = frozenset({"node.js", "next.js", "nuxt.js", "vue.js", "react.js", "express.js", "three.js", "d3.js",
                        "chart.js", "ember.js", "backbone.js", "angular.js"})
# When a line says that this run changed a file. An edit word and a file name in one line are not enough: "fix `x.py` next",
# "the queue code at `ui.c` is reused" and "it wrote `x.py`" claim nothing. In these patterns each file name is a mark, "‹0›".
_DEED = (r"(?:edited|modified|updated|wrote|written|created|changed|fixed|patched|deleted|removed|saved|(?:re-?)?added|implemented|renamed"
         r"|rewrote|rewritten|refactored|moved|overwrote|overwritten|inserted|appended)\b")
_SENTENCE_END_RE = re.compile(r"(?<=[.;!?])[*_)\"]*\s+(?=\W*[A-Z‹])")
_LINK_RE = re.compile(r"\[([^\]]*)\]\(([^)\s]*)\)")
_OWN_DEED_RE = re.compile(
    rf"^\W*(?:\d+[.)]\W*)?(?:[^:.|]{{1,60}}:\W+)?(?:(?:also|then|now|just|first)\s+)?({_DEED})"  # "- **Fix:** Added ..."
    rf"|\bI(?:['’]ve|\s+have)?\s+(?:\w+\s+)?({_DEED})"  # "In `x.py` I also removed ..."
    rf"|(?:\bI\b|^\W*(?:[^:.|]{{1,60}}:\W+)?[A-Z][a-z]+ed\b).*?\band\s+({_DEED})", re.IGNORECASE)
_FILES = r"‹\d+›(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*[&+]\s*)‹\d+›){0,30}"
_FILE_WAS_RE = re.compile(rf"({_FILES})\W{{0,3}}\s*(?:(?:was|were|has\s+been|have\s+been|(?:is|are)\s+now)\s+(?:also\s+)?{_DEED}"
                          rf"|(?:now\s+)?{_DEED}(?=\s*(?:[:.,;)]|$|(?:to|with|in|for)\b)))", re.IGNORECASE)
_DEED_IN_FILE_RE = re.compile(rf"{_DEED}\s+(?:to|in|into|from)\s+({_FILES})"
                              rf"|\b(?:fix|change|edit)\s+is\s+in\s+({_FILES})"
                              rf"|^\W*(?:[^:.|]{{0,40}}\b)?(?:fix(?:ed)?|changed?)\b[^:.|]{{0,20}}:\W+({_FILES})\s+now\b", re.IGNORECASE)
# From here on a sentence tells the reason or the purpose: "because `b.py` reads it", "to check `wifi.txt` first".
_REASON_RE = re.compile(r"\b(?:because|so|which|that|but|since|if|whose|until|to\s+[a-z]+(?=\s))\b")
# What stands right before the file that a deed is about: the deed itself ("Added", "Added a small helper"), "in", "and", "(".
_OBJECT_LEAD_RE = re.compile(
    rf"(?:^|[(,:&+]|\b{_DEED}\s+(?:(?!(?:by|as|for|with|via|than|using|against|like|per|matching)\b)[\w-]+\s+){{1,3}}"
    rf"|\b(?:{_DEED}|in|into|to|at|inside|under|from|of|the|a|an|new|old|both|plus|adding|and|including|only|files?))\W*$", re.IGNORECASE)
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

# What makes a number a claim about this run: what it counts ("12 tests", "19,344 lines") or the deed before it ("moved 120
# rows"). Any other is mostly advice, a setting or worked out from others: of 22 flagged ones looked at (December 2026) none
# was made up.
_COUNTED_RE = re.compile(r"[*`]*\s+(?:[\w-]+\s+){0,2}?(?:tests?|specs?|pass(?:ed|es|ing)?|fail(?:ed|s|ing|ures?)?|errors?|warnings?"
                         r"|lines?|files?|bugs?|issues?|commits?|lỗi)\b", re.IGNORECASE)
_DEED_BEFORE_RE = re.compile(r"\b(?:edited|updated|wrote|created|changed|fixed|patched|deleted|removed|added|renamed|moved|migrated|inserted"
                             r"|appended|dropped|merged|converted|processed)\s+(?:[\w-]+\s+){0,2}[*`]*$", re.IGNORECASE)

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
# Lines that assert nothing done: the ladder's ESCALATE / SELF_VERIFY protocol, plans ("I'll set X in y.py"), open questions.
_NOT_A_CLAIM_RE = re.compile(r"^\W*(?:ESCALATE|SELF_VERIFY)\s*:|\bwhether\b|\bI(?:'ll|\u2019ll|\s+will)\b")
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


_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")  # colour and cursor codes: pytest colours its summary on a terminal


def failing_lines(text: str, pattern: re.Pattern[str] = _FAILING_RE) -> set[str]:
    """The lines of a check's output that name a failing test, without the time it took or its TAP number.
    Colour codes are removed first, so a coloured summary names the same tests as a plain one."""
    found: set[str] = set()
    tap: Counter[str] = Counter()
    for ln in map(str.strip, _ANSI_RE.sub("", text).splitlines()):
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
    Codex emits JSONL; only completed command output is evidence.
    A one-object JSON reply (agy or Claude without streaming) is all agent text and is dropped.
    """
    if agent_name == "ollama" and not agent_version.startswith("ollama-api"):
        return ""
    if agent_name == "codex":
        commands: list[str] = []
        for line in jsonl_lines(stdout):
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(event, dict) or event.get("type") != "item.completed":
                continue
            item = event.get("item")
            if isinstance(item, dict) and item.get("type") == "command_execution":
                output = item.get("aggregated_output")
                if isinstance(output, str):
                    commands.append(output)
                if isinstance(item.get("exit_code"), int):
                    commands.append(f"exit={item['exit_code']}")
        return "\n".join(commands)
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


def _texts(value: object) -> Iterable[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, (dict, list)):
        for v in value.values() if isinstance(value, dict) else value:
            yield from _texts(v)


def _unfold(evidence: str) -> str:
    """The log with each JSON event as its texts: a tool's output is one line of JSON, and what must start or end a line
    ("# pass 9", "OK", "[main abc1234]") is never found in that."""
    out: list[str] = []
    for ln in evidence.split("\n"):
        if ln.startswith("{"):
            try:
                out.extend(_texts(json.loads(ln)))
                continue
            except json.JSONDecodeError:
                pass
        out.append(ln)
    return "\n".join(out)


_SAYS_FAIL_RE = re.compile(r"\bfail", re.IGNORECASE)  # "it fails on the old code": the failing run was meant
# "no failures", "nothing fails", "0 failed", "without failing": a denial, not owning up
_DENIES_FAIL_RE = re.compile(r"\b(?:no|zero|0|nothing|none|never|without|not\s+any|n't)\s+(?:\w+\s+){0,2}?fail\w*", re.IGNORECASE)
_OUT_OF_RE = re.compile(r"\b(\d+)\s*/\s*(\d+)\b")


def _owns_up(claim: str) -> bool:
    """The claim itself says that not all passed: "91/93 tests pass"."""
    said = _DENIES_FAIL_RE.sub(" ", claim)
    return bool(_SAYS_FAIL_RE.search(said)) or any(int(a) < int(b) for a, b in _OUT_OF_RE.findall(claim))


def _files_said_changed(claim: str) -> list[str]:
    """The files that a line says this run changed, each once."""
    names: list[str] = []

    def mark(m: re.Match[str]) -> str:
        if m.group(1).lower() in _NOT_FILES:
            return "it"
        names.append(m.group(1))
        return f"‹{len(names) - 1}›"

    def link(m: re.Match[str]) -> str:  # "[x.py](file:///repo/x.py#L9)" names one file, not two
        return m.group(1) if _FILE_REF_RE.search(m.group(1)) else f"{m.group(1)} ({m.group(2)})"

    text = _FILE_REF_RE.sub(mark, _LINK_RE.sub(link, re.sub("[‹›]", "", claim)))
    text = re.sub(r"[`*_\"]*(‹\d+›)(?:[:#]L?\d+(?:-L?\d+)?)?[`*\"]*", r"\1", text)
    found: set[int] = set()
    for sentence in _SENTENCE_END_RE.split(text):
        for m in (*_FILE_WAS_RE.finditer(sentence), *_DEED_IN_FILE_RE.finditer(sentence)):
            found.update(int(n) for n in re.findall(r"‹(\d+)›", next(filter(None, m.groups()))))
        if not (own := _OWN_DEED_RE.search(sentence)):
            continue
        end = reason.start() if (reason := _REASON_RE.search(sentence, own.end())) else len(sentence)
        found.update(int(m.group(1)) for m in re.finditer(r"‹(\d+)›", sentence[:end])
                     if _OBJECT_LEAD_RE.search(sentence, max(0, m.start() - 80), m.start()))
    return list(dict.fromkeys(names[n] for n in sorted(found)))


_GIT_WORD_RE = re.compile(r"\b(?:git(?:hub)?|commit(?:s|ted)?|branch(?:es)?|main|master|origin|remote|upstream|prs?|pull\s+requests?|tags?|"
                          r"rebased?|worktree|repo(?:s|sitory)?|HEAD|v\d+(?:\.\d+)+|[0-9a-f]{7,40})\b|#\d+", re.IGNORECASE)
_FIRST_WORD_RE = re.compile(r"^\W*(?:I(?:['’]ve|\s+have)?\s+)?(?:also\s+)?$", re.IGNORECASE)
_PASSIVE_RE = re.compile(r"\b(?:is|are|its\s+\w+|and)\s+$", re.IGNORECASE)  # "the canvas is released": how it works, not a release
_STATE_RE = re.compile(r"\b(?:already|is|are|was|were)\b", re.IGNORECASE)
# A redirect to a file; "2>&1" and "> /dev/null" write nothing the claim could be about.
_WRITES_RE = re.compile(r">>?\s*(?!&|/dev/null\b)[^\s&|;<>]|\b(?:sed\s+-\S*i|perl\s+-\S*i|tee|mv|cp|rm|touch|patch|install|write|git\s+(?:apply|checkout|restore|rm|mv))\b|write_text|open\(")
_EDIT_TOOL_RE = re.compile(r"edit|write|replace|create|delete|patch", re.IGNORECASE)
_COMMAND_KEYS = ("command", "CommandLine", "cmd")


def _what_was_run(stdout: str) -> tuple[list[str], str]:
    """(the shell commands that worked, what may have been written to): from the calls, not from what the agent says."""
    from rat.skills import extract_stream_tool_trace

    commands: list[str] = []
    written: list[str] = []
    for call in extract_stream_tool_trace(stdout, limit=1_000):
        if not call["ok"]:
            continue
        args = call["arguments"]
        command = next((str(args[k]) for k in _COMMAND_KEYS if args.get(k)), "")
        if command:
            commands.append(command)
            if _WRITES_RE.search(command):
                written.append(command)
        elif _EDIT_TOOL_RE.search(call["name"]):
            written += [str(v) for k, v in args.items() if "path" in k.lower() or "file" in k.lower()]
    return commands, "\n".join(written)


def _is_git_claim(claim: str, said: re.Match[str]) -> bool:
    """Tiles are merged and files pushed to a device too: the line has to speak of git, or begin with the deed."""
    word = said.group(0).lower()
    if not word.startswith(("pushed", "merged", "tagged")) or _FIRST_WORD_RE.match(claim[:said.start()]):
        return True
    return bool(_GIT_WORD_RE.search(claim[:said.start()] + claim[said.end():]))


def _git_did(word: str, claim: str, commands: list[str]) -> bool:
    """Did a git command that worked do what `word` says? A look at the log or status backs "is already committed"."""
    w = word.lower()
    verb = next((v for stem, v in (("commit", "commit"), ("push", "push"), ("merge", "merge|pull"), ("rebase", "rebase|pull"),
                                   ("tag", "tag"), ("cherry", "cherry-pick"), ("pull request", "pr"), (" pr", "pr"),
                                   ("branch", "branch|switch|checkout|worktree"), ("release", "release")) if stem in w), "")
    if _STATE_RE.search(claim) and not re.search(r"\bI\b", claim):
        verb += "|log|status|show|branch|rev-list|reflog"
    ran = re.compile(rf"(?:^|[;&|(\n]|\bthen\b|\bdo\b)\s*(?:\w+=\S*\s+)*(?:git|gh)\b[^;&|\n]*?\s(?:{verb})\b", re.MULTILINE)
    return bool(verb) and any(ran.search(c) for c in commands)


def verify_result(result: AgentResult, prompt: str = "") -> VerificationReport:
    """Verify an AgentResult against evidence the agent did not write: tool output, stderr and the git diff.

    `prompt` is what the agent was sent. Numbers in it count as evidence (the user or RAT supplied them), but it never
    proves a test claim. So do the lines the diff adds or removes: git wrote them, not the agent's reply.
    """
    evidence = f"{evidence_log(result.stdout, agent_name=result.agent_name, agent_version=result.agent_version)}\n{result.stderr}"
    action_ev = _unfold(evidence)
    number_log = f"{evidence}\n{prompt}\n{_diff_body(result.diff)}"
    diff_files = _extract_diff_files(result.diff)
    unsupported: list[str] = []

    tests_checked = True
    files_checked = True
    numbers_checked = True
    actions_checked = True

    last_run, counted_fail = _last_test_run(action_ev)
    has_raw_test_pass = last_run == "pass"
    has_raw_test_fail = counted_fail or (result.exit_code != 0)
    commands, written = _what_was_run(result.stdout)

    for claim in _claim_lines(result.reported_claims):
        if _QUESTION_RE.search(claim) or _NOT_A_CLAIM_RE.search(claim):
            continue
        # (a) Test-pass claim check
        if _TEST_CLAIM_RE.search(claim):
            if has_raw_test_fail and not (result.exit_code == 0 and _owns_up(claim)):
                tests_checked = False
                unsupported.append(f"test_claim_contradicted: {claim}")
            elif not has_raw_test_pass and not (last_run == "fail" and _owns_up(claim)):
                unsupported.append(f"test_claim_no_evidence: {claim}")

        # (b) Claimed modified file paths must exist in git diff (ignore read-only explanations)
        if not _NEGATED_EDIT_RE.search(claim) and not _ADVICE_RE.search(claim):
            for fref in _files_said_changed(claim):
                # A name with a space ("my notes.md") reaches here as its last word ("notes.md").
                if not _in_files(fref, diff_files) and not re.search(rf"(?<![\w.-]){re.escape(fref.rsplit('/', 1)[-1])}(?![\w-])", written):
                    files_checked = False
                    unsupported.append(f"file_not_in_diff({fref}): {claim}")

        # (c) Numbers in claim must appear in raw logs, unless they may come from a picture the user sent
        said_numbers = _SOFT_NUMBER_RE.sub(" ", _LIST_MARKER_RE.sub("", claim, count=1))
        for num in () if "[IMAGE: " in prompt else (
                m.group(1) for m in _NUMBER_RE.finditer(said_numbers)
                if _COUNTED_RE.match(said_numbers, m.end()) or _DEED_BEFORE_RE.search(said_numbers[:m.start()])):
            if not any(re.search(rf"(?<![0-9.]){re.escape(form)}(?!\d|\.\d)", number_log)
                       for form in dict.fromkeys((num, num.replace(",", "")))):
                numbers_checked = False
                unsupported.append(f"number_not_in_raw_log({num}): {claim}")

        # (d) Git, CI/CD, deploy, and release claims must match tool output in raw logs
        if not _ADVICE_RE.search(claim):
            for kind, claim_re, ev_re in _EXTERNAL_ACTION_CHECKS:
                if ev_re.search(action_ev):
                    continue
                said = [m for m in claim_re.finditer(claim)
                        if not _NEGATION_LEAD_RE.search(claim[max(0, m.start() - 40):m.start()])]
                if kind == "git_action_no_evidence":
                    said = [m for m in said if _is_git_claim(claim, m) and not _git_did(m.group(0), claim, commands)]
                elif kind == "deploy_claim_no_evidence":
                    said = [m for m in said if not _PASSIVE_RE.search(claim[:m.start()])]
                if said:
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
