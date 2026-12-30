"""turn_flow: the engine walks the turn graph. The agent is scripted; what is asserted is which calls are made and how
the turn ends."""
from __future__ import annotations

import json
import shlex
import subprocess
import sys
import threading
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import model_ladder, turn_flow
from rat.adapters.base import AgentResult
from rat.commands.cmd_changes import _cmd_undo
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import TurnOutcome
from rat.store import project_slug
from rat.turn_record import record_turn
from rat.turn_verify import verify_outcome
from rat.verifier import CheckResult, VerificationReport
from rat.worktree import snapshot_tree

RED = CheckResult("pytest -q", 1, 2.0, "E   assert 1 == 2")
GREEN = CheckResult("pytest -q", 0, 2.0, "1 passed")


def _out(check=None, *, diff="", exit_code=0, status="verified", agent="agy-gemini", tokens=1000, stopped="", text="ok",
         **kw) -> TurnOutcome:
    res = AgentResult(stdout="", stderr="", exit_code=exit_code, diff=diff, agent_name=agent, tokens=tokens,
                      stopped_reason=stopped)
    kw.setdefault("changed", bool(diff) or check is not None)
    return TurnOutcome("t", res, VerificationReport(status=status), Path("raw"), text, check=check, **kw)


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    for name in ("RAT_FIX_CHECK", "RAT_ESCALATE_CHECK", "RAT_AUTO_CONTINUE", "RAT_LOOP_TOKEN_BUDGET",
                 "RAT_CLAUDE_DEFAULT_MODEL"):
        monkeypatch.delenv(name, raising=False)


class Run:
    """One user turn on scripted attempts."""

    def __init__(self, tmp_path, replies, lane="claude", on_call=None):
        self.eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
        self.work = tmp_path
        self.calls: list[tuple[str, dict]] = []

        def attempt(prompt, workdir, *args, **kwargs):
            self.calls.append((prompt, kwargs))
            if on_call:
                on_call(len(self.calls))
            return replies[len(self.calls) - 1]

        self.eng._execute_chat_turn = attempt
        self.eng._escalation_lane = lambda tried: lane

    def go(self, prompt="add a flag", **kw):
        self.out = self.eng.execute_chat_turn(prompt, self.work, "c", None, **kw)
        return self.out.flow

    @property
    def roles(self):
        return [kw.get("role", "primary") for _, kw in self.calls]


def _nodes(flow):
    return [(s.node, s.ok) for s in flow.path if s.node != "rules"]


def test_a_good_first_attempt_is_one_call(tmp_path):
    r = Run(tmp_path, [_out(GREEN)])
    flow = r.go()
    assert flow.end == "passed" and flow.changed and _nodes(flow) == [("do", True), ("check", True)]
    assert len(r.calls) == 1


def test_a_question_is_one_call_and_answered(tmp_path):
    r = Run(tmp_path, [_out()])
    flow = r.go("why?")
    assert flow.end == "answered" and not flow.changed and len(r.calls) == 1


def test_a_change_nothing_checked_says_so(tmp_path):
    flow = Run(tmp_path, [_out(diff="+x", check_note="none", status="low")]).go()
    assert (flow.end, flow.reason) == ("not checked", "none")


def test_red_then_green_is_two_calls(tmp_path):
    r = Run(tmp_path, [_out(RED, diff="+x = 1", status="rejected"), _out(GREEN)])
    flow = r.go()
    assert _nodes(flow) == [("do", True), ("check", False), ("fix", True), ("check", True)] and flow.end == "passed"
    prompt, kw = r.calls[1]
    assert kw["role"] == "check_fix" and kw["lean"] and "assert 1 == 2" in prompt and "+x = 1" in prompt


def test_second_fix_goes_to_another_lane_with_the_task(tmp_path):
    r = Run(tmp_path, [_out(RED), _out(RED, diff="+y"), _out(RED)])
    flow = r.go("add a flag", pinned_agent="agy-gemini")
    prompt, kw = r.calls[2]
    assert kw["role"] == "check_escalation" and kw["pinned_agent"] == "claude" and not kw.get("lean")
    assert "add a flag" in prompt and "assert 1 == 2" in prompt and "+y" in prompt
    assert flow.end == "failed" and "after 2 fixes" in flow.reason and "/tree" in flow.reason


def test_positional_lane_and_model_are_replaced_not_doubled(tmp_path):
    r = Run(tmp_path, [_out(RED), _out(RED), _out(GREEN)])
    out = r.eng.execute_chat_turn("add a flag", tmp_path, "c", None, "agy-gemini", "some-model")
    assert out.flow.end == "passed" and len(r.calls) == 3


def test_second_fix_on_the_ladder_climbs_one_rung(tmp_path):
    offer = model_ladder.LadderOffer("escalate", 1, "routine", "project check still fails", "p", "neon-low",
                                     lane="agy-gemini")
    r = Run(tmp_path, [_out(RED), _out(RED, ladder_offer=offer), _out(GREEN)])
    r.eng._ladder_turns()[f"{project_slug(tmp_path.resolve())}:c"] = (None, "add a flag")
    said = []
    flow = r.go(on_switch=lambda *a: said.append(a))
    assert r.roles == ["primary", "check_fix", "escalation"] and flow.end == "passed"
    assert r.calls[2][0].startswith("add a flag") and "[Escalated from neon-low" in r.calls[2][0]
    assert model_ladder.load_ladder(r.eng.store, tmp_path, "c").kept_rung == 1 and said


def test_an_empty_usage_limit_is_not_retried_on_a_bigger_model(tmp_path):
    hit = _out(exit_code=1, status="rejected", agent="claude", text="You've hit your 5-hour limit · resets 2am")
    r = Run(tmp_path, [hit])
    flow = r.go()
    assert r.roles == ["primary"] and flow.end == "failed"


def test_haiku_with_a_red_check_is_fixed_not_restarted(tmp_path):
    r = Run(tmp_path, [_out(RED, agent="claude", status="rejected"), _out(GREEN, agent="claude")])
    r.go()
    assert r.roles == ["primary", "check_fix"]


def test_a_crashed_haiku_run_still_goes_to_sonnet_once(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", "haiku")
    crash = _out(exit_code=1, status="rejected", agent="claude")
    r = Run(tmp_path, [crash, crash])
    flow = r.go()
    assert [kw.get("model") for _, kw in r.calls] == [None, "sonnet"] and flow.end == "failed"


def test_a_failed_hook_is_a_failed_run_even_when_the_check_passed(tmp_path):
    flow = Run(tmp_path, [_out(GREEN, status="rejected", hook_failed=True)]).go()
    assert flow.end == "failed"


def test_budget_spent_stops_stronger_and_the_second_fix_but_not_the_first(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "500")
    r = Run(tmp_path, [_out(RED), _out(RED)])
    assert r.go().end == "failed" and r.roles == ["primary", "check_fix"]
    r = Run(tmp_path, [_out(exit_code=1, status="rejected", agent="claude")])
    assert r.go().end == "failed" and len(r.calls) == 1


@pytest.mark.parametrize("env, first, calls, end", [
    ("RAT_FIX_CHECK", _out(RED), 1, "failed"),
    ("RAT_ESCALATE_CHECK", _out(RED), 2, "failed"),
    ("RAT_AUTO_CONTINUE", _out(exit_code=1, status="low", stopped="turn_cap"), 1, "stopped"),
])
def test_settings_shut_their_nodes(tmp_path, monkeypatch, env, first, calls, end):
    monkeypatch.setenv(env, "0")
    r = Run(tmp_path, [first, first, first])
    assert r.go().end == end and len(r.calls) == calls


def test_a_worktree_turn_gets_no_fix(tmp_path):
    r = Run(tmp_path, [_out(RED, worktree_path=tmp_path)])
    assert r.go().end == "failed" and len(r.calls) == 1


def test_cancel_between_nodes_makes_no_further_call(tmp_path):
    stop = threading.Event()
    r = Run(tmp_path, [_out(RED)], on_call=lambda n: stop.set())
    assert r.go(cancel_event=stop).end == "cancelled" and len(r.calls) == 1


def test_later_attempts_get_the_first_attempts_start_tree(tmp_path):
    r = Run(tmp_path, [_out(RED, start_tree="aaa"), _out(RED, start_tree="bbb"), _out(GREEN, start_tree="ccc")])
    r.go()
    assert [kw.get("turn_start") for _, kw in r.calls] == [None, "aaa", "aaa"]


def test_a_change_from_an_earlier_attempt_is_not_forgotten(tmp_path, monkeypatch):
    """The run that made the change crashed; the stronger one finds nothing left to do."""
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", "haiku")
    r = Run(tmp_path, [_out(diff="+x", exit_code=1, status="rejected", agent="claude"),
                       _out(agent="claude", changed=True, check_note="none", status="low")])
    flow = r.go()
    assert flow.end == "not checked" and flow.changed


def test_node_callback_sees_the_calls_in_order(tmp_path):
    seen = []
    Run(tmp_path, [_out(RED), _out(GREEN)]).go(on_node=seen.append)
    assert seen == ["do", "fix"]  # rules and check run inside an attempt, which reports them itself


def test_the_result_carries_no_open_ladder_offer(tmp_path):
    offer = model_ladder.LadderOffer("at_ceiling", 3, "routine", "the run failed", "", "opus", lane="claude")
    said = []
    r = Run(tmp_path, [_out(exit_code=1, status="rejected", ladder_offer=offer)])
    r.eng._ladder_turns()[f"{project_slug(tmp_path.resolve())}:c"] = (None, "x")
    r.go(on_switch=lambda *a: said.append(a))
    assert r.out.ladder_offer is None and "ceiling" in said[0][3]


def test_an_unchanged_outcome_is_returned_as_it_was(tmp_path):
    first = _out(GREEN, text="hello")
    r = Run(tmp_path, [first])
    r.go()
    assert replace(r.out, flow=None) == first


# ── the proof on the old code: a real repo, a real check, an agent that only edits files ─────────────────────────────

CHECK = f"{shlex.quote(sys.executable)} -B test_app.py"


def _git(cwd, *args):
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True,
                          capture_output=True, text=True).stdout


def _write(name, text):
    return lambda root: (root / name).write_text(text)


BREAK = _write("app.py", "def f():\n    return 0\n")
FIX = _write("app.py", "def f():\n    return 2\n")
TEST = _write("test_app.py", "import app\nassert app.f() == 2\n")
DOCS = _write("notes.md", "more\n")


class Repo:
    def __init__(self, tmp_path):
        self.root = tmp_path / "repo"
        self.root.mkdir()
        _write("app.py", "def f():\n    return 1\n")(self.root)
        _write("test_app.py", "import app\nassert app.f() > 0\n")(self.root)
        _git(self.root, "init", "-q")
        _git(self.root, "add", "-A")
        _git(self.root, "commit", "-qm", "init")
        self.eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
        self.eng.store.set_check_cmd(self.root, CHECK)
        self.eng._escalation_lane = lambda tried: None
        self.calls: list[tuple[str, dict]] = []
        self.nodes: list[str] = []

    def go(self, prompt, *attempts, cancel=None, worktree=None):
        """Each attempt is the edits one model call makes."""
        def attempt(text, workdir, *args, turn_start=None, **kw):
            self.calls.append((text, kw))
            before = snapshot_tree(self.root)
            for edit in attempts[len(self.calls) - 1]:
                edit(self.root)
            return verify_outcome(self.eng.store, self.root, _out(agent="agy-gemini", worktree_path=worktree), "agy-gemini",
                                  "build", before, cancelled=False, timeout=30.0, turn_start=turn_start,
                                  cancel_event=cancel, repairs=kw.get("repairs", False))

        self.eng._execute_chat_turn = attempt
        self.out = self.eng.execute_chat_turn(prompt, self.root, "c", None, on_node=self.nodes.append,
                                              cancel_event=cancel)
        assert len(_git(self.root, "worktree", "list").splitlines()) == 1  # no worktree of a proof is left behind
        return self.out.flow


@pytest.fixture
def repo(tmp_path, monkeypatch):
    # The tests rewrite app.py at the same length within one second. Python's bytecode cache compares only whole seconds
    # and the length, so on a fast machine the check would run the old app.py.
    monkeypatch.setenv("PYTHONDONTWRITEBYTECODE", "1")
    return Repo(tmp_path)


def test_a_fix_with_its_test_is_proven_in_one_call(repo):
    flow = repo.go("fix f", [FIX, TEST])
    assert flow.end == "proven" and len(repo.calls) == 1
    assert _nodes(flow) == [("do", True), ("check", True), ("prove", True)] and repo.nodes == ["do", "prove"]


def test_a_bug_fix_without_a_test_gets_one_call_to_add_it(repo):
    flow = repo.go("fix f", [FIX], [TEST])
    assert flow.end == "proven" and len(repo.calls) == 2
    prompt, kw = repo.calls[1]
    assert "Add one test that fails without your change" in prompt and kw["role"] == "check_fix" and kw["lean"]


def test_a_feature_without_a_test_ends_passed_no_test_covers_it(repo):
    flow = repo.go("make f return two", [FIX])
    assert (flow.end, flow.reason) == ("passed", "no test covers it") and len(repo.calls) == 1


def test_add_test_that_still_proves_nothing_is_not_repeated(repo):
    flow = repo.go("fix f", [FIX], [_write("test_app.py", "import app\nassert app.f() >= 0\n")])
    assert (flow.end, flow.reason) == ("passed", "no test covers it") and len(repo.calls) == 2


def test_add_test_that_changes_nothing_ends_passed(repo):
    flow = repo.go("fix f", [FIX], [])
    assert (flow.end, flow.reason) == ("passed", "no test covers it") and len(repo.calls) == 2


def test_add_test_that_breaks_the_check_goes_to_fix(repo):
    flow = repo.go("fix f", [FIX], [_write("test_app.py", "import app\nassert app.f() == 3\n")], [TEST])
    assert flow.end == "proven" and [n for n, _ in _nodes(flow)][-4:] == ["check", "fix", "check", "prove"]


def test_docs_only_changes_are_not_proven(repo, monkeypatch):
    monkeypatch.setattr(turn_flow, "prove_change", lambda *a, **kw: pytest.fail("no proof for docs"))
    flow = repo.go("fix the notes", [DOCS])
    assert (flow.end, flow.reason) == ("passed", "only docs changed") and len(repo.calls) == 1


def test_a_check_over_30_seconds_is_not_proven(tmp_path, monkeypatch):
    monkeypatch.setattr(turn_flow, "prove_change", lambda *a, **kw: pytest.fail("too slow to prove"))
    r = Run(tmp_path, [_out(replace(GREEN, seconds=31.0), start_tree="aaa")])
    flow = r.go("fix f")
    assert flow.end == "passed" and "31s" in flow.reason and len(r.calls) == 1


def test_cancel_during_the_proof_ends_cancelled(repo, monkeypatch):
    stop = threading.Event()
    monkeypatch.setattr(turn_flow, "prove_change", lambda *a, **kw: stop.set() or "unknown")
    assert repo.go("fix f", [FIX, TEST], cancel=stop).end == "cancelled"


def test_a_worktree_turn_is_not_proven(repo, tmp_path, monkeypatch):
    monkeypatch.setattr(turn_flow, "prove_change", lambda *a, **kw: pytest.fail("not in a worktree"))
    assert repo.go("fix f", [FIX, TEST], worktree=repo.root).end == "passed"


def test_changed_tests_only_is_passed_with_its_reason(repo):
    flow = repo.go("fix the test", [_write("test_app.py", "import app\nassert app.f() == 1\n")])
    assert (flow.end, flow.reason) == ("passed", "only tests changed") and len(repo.calls) == 1


# ── rules ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def _rule(root, match="return 7", text=None):
    (root / ".rat").mkdir(exist_ok=True)
    (root / ".rat/rules.json").write_text(text or json.dumps(
        {"rules": [{"kind": "pattern", "files": "*.py", "match": match, "message": "never seven"}]}))


SEVEN = _write("app.py", "def f():\n    return 7\n")


def test_a_broken_rule_goes_to_fix_before_the_check_runs(repo):
    _rule(repo.root)
    repo.eng.store.set_check_cmd(repo.root, f"echo run >> {shlex.quote(str(repo.root.parent / 'ran'))}; {CHECK}")
    flow = repo.go("make f return two", [SEVEN], [FIX])
    assert [n for n, _ in _nodes(flow)] == ["do", "fix", "check", "prove"] and flow.end == "passed"
    assert ("rules", False) in [(s.node, s.ok) for s in flow.path]
    prompt, kw = repo.calls[1]
    assert "app.py:2: never seven" in prompt and "return 7" in prompt and kw["role"] == "check_fix"
    assert (repo.root.parent / "ran").read_text().count("run") == 2  # once for the fix, once on the old code


def test_a_violation_left_by_an_earlier_attempt_still_counts(repo):
    _rule(repo.root)
    flow = repo.go("make f return two", [SEVEN], [DOCS])
    assert flow.end == "failed" and "breaks a rule after 1 fix" in flow.reason
    assert repo.out.rule_hits == ("app.py:2: never seven",) and repo.out.verdict.status == "rejected"


def test_a_line_that_was_there_before_the_turn_is_not_a_violation(repo):
    SEVEN(repo.root)
    _rule(repo.root)
    assert repo.go("write notes", [DOCS]).end == "passed"


def test_an_unreadable_rules_file_ends_failed_without_a_call(repo):
    _rule(repo.root, text="{")
    flow = repo.go("make f return two", [FIX])
    assert flow.end == "failed" and "rules.json" in flow.reason and len(repo.calls) == 1


def test_an_answer_does_not_read_the_rules(repo):
    _rule(repo.root, text="{")
    assert repo.go("why?", []).end == "answered"


def test_rules_run_in_the_turns_worktree(repo, tmp_path):
    _rule(repo.root)
    wt = tmp_path / "wt"
    _git(repo.root, "worktree", "add", "-q", "--detach", str(wt))
    out = _out(diff="diff --git a/app.py b/app.py\n--- a/app.py\n+++ b/app.py\n@@ -2,1 +2,1 @@\n+    return 7\n",
               worktree_path=wt)
    out = verify_outcome(repo.eng.store, repo.root, out, "agy-gemini", "build", None, cancelled=False, timeout=5.0)
    assert out.rule_hits == ("app.py:2: never seven",) and out.check is None


def test_second_fix_of_a_broken_rule_names_the_rule(repo):
    _rule(repo.root)
    repo.eng._escalation_lane = lambda tried: "claude"
    # the helper sets no lane of its own
    flow = repo.go("make f return two", [SEVEN], [DOCS], [FIX])
    assert flow.end == "passed" and "never seven" in repo.calls[2][0] and "project check" not in repo.calls[2][0]


# ── the change of the whole turn ──────────────────────────────────────────────────────────────────────────────────────

def _finish(repo, start, before, prompt="p"):
    """What the engine does after an attempt: judge it, then save the turn."""
    out = verify_outcome(repo.eng.store, repo.root, _out(agent="agy-gemini"), "agy-gemini", "build", before,
                         cancelled=False, timeout=30.0, turn_start=start)
    record_turn(repo.eng.store, None, repo.root, "c", prompt, out, {}, cancelled=False, extract_state=False)
    return out


def _saved(repo):
    return repo.eng.store.load_turns(repo.root, chat_id="c")


def test_the_card_gets_the_change_of_the_whole_turn(repo):
    repo.go("fix f", [FIX], [TEST])
    assert "+++ b/app.py" in repo.out.result.diff and "+++ b/test_app.py" in repo.out.result.diff


def test_undo_after_two_attempts_reverts_both(repo, monkeypatch):
    before = {p.name: p.read_text() for p in repo.root.glob("*.py")}
    start = snapshot_tree(repo.root)
    FIX(repo.root)
    _finish(repo, None, start)
    second = snapshot_tree(repo.root)
    TEST(repo.root)
    _finish(repo, start, second)
    one, two = _saved(repo)
    assert "test_app.py" not in one.change and "+++ b/app.py" not in two.diff  # /rewind takes them one by one
    monkeypatch.setattr("builtins.input", lambda q="": "y")
    _cmd_undo("/undo", SimpleNamespace(engine=repo.eng, cwd=repo.root, chat_id="c"))
    assert {p.name: p.read_text() for p in repo.root.glob("*.py")} == before


def test_a_second_attempt_that_takes_everything_back_leaves_nothing_to_undo(repo):
    start = snapshot_tree(repo.root)
    old = (repo.root / "app.py").read_text()
    FIX(repo.root)
    _finish(repo, None, start)
    second = snapshot_tree(repo.root)
    (repo.root / "app.py").write_text(old)
    _finish(repo, start, second)
    assert _saved(repo)[1].diff and _saved(repo)[1].change == ""


def test_the_second_fix_sees_all_edits_of_the_turn(repo):
    repo.eng._escalation_lane = lambda tried: "claude"
    bad = _write("app.py", "def f():\n    return -1\n")
    repo.go("make f return two", [bad], [DOCS], [FIX])
    assert "return -1" in repo.calls[2][0]


# ── a failing hook beside a red check, and the price of asking git ─────────────────────────────────────────────────────

BAD = _write("app.py", "def f():\n    return -1\n")


@pytest.mark.parametrize("rule", [False, True])
def test_a_failing_hook_does_not_take_the_fix_away(repo, rule):
    (repo.root / ".rat").mkdir()
    (repo.root / ".rat/hooks.json").write_text(json.dumps({"on_turn_complete": [{"cmd": f"grep -q -- -1 app.py && exit 1 || exit 0"}]}))
    if rule:
        _rule(repo.root, match="return -1")
    flow = repo.go("make f return two", [BAD], [FIX])
    assert len(repo.calls) == 2 and repo.calls[1][1]["role"] == "check_fix" and flow.end == "passed"


def test_the_changed_files_are_asked_for_once_per_attempt(repo, monkeypatch):
    asked, real = [], turn_flow.changed_since
    monkeypatch.setattr(turn_flow, "changed_since", lambda *a: asked.append(a) or real(*a))
    repo.go("make f return two", [BAD], [FIX])
    assert len(asked) == 1  # only the green attempt needs it


# ── a check that failed before the turn: nobody is blamed and no call is spent on it ─────────────────────────────────

PYTEST = f"{shlex.quote(sys.executable)} -m pytest -q -p no:cacheprovider test_app.py"
OLD_RED = "def test_old():\n    assert False\n"
MORE = _write("app.py", "def f():\n    return 1\n\n\ndef g():\n    return 3\n")


@pytest.fixture
def red_repo(repo):
    """Its check fails before anyone touches it."""
    _write("test_app.py", f"import app\n\n\ndef test_f():\n    assert app.f() == 1\n\n\n{OLD_RED}")(repo.root)
    _git(repo.root, "commit", "-qam", "red")
    repo.eng.store.set_check_cmd(repo.root, PYTEST)
    return repo


def test_a_check_that_was_red_before_the_turn_is_named_as_old(red_repo):
    flow = red_repo.go("add g", [MORE])
    assert flow.end == "not checked" and len(red_repo.calls) == 1
    assert flow.reason == "the check already failed before this turn: test_app.py::test_old"
    assert red_repo.out.verdict.status == "low"  # unproven, not the agent's failure


def test_the_next_turn_knows_it_without_a_second_run(red_repo, monkeypatch):
    red_repo.go("add g", [MORE])
    red_repo.calls.clear()
    monkeypatch.setattr("rat.turn_verify.check_old_code", lambda *a, **k: pytest.fail("the last result was enough"))
    flow = red_repo.go("add notes", [DOCS])
    assert flow.end == "not checked" and "already failed" in flow.reason and len(red_repo.calls) == 1


def test_a_new_failure_beside_an_old_one_is_fixed(red_repo):
    flow = red_repo.go("change f", [BREAK], [_write("app.py", "def f():\n    return 1\n")])
    assert [kw.get("role", "primary") for _, kw in red_repo.calls] == ["primary", "check_fix"]
    assert flow.end == "not checked" and "already failed" in flow.reason  # only the old one is left


def test_a_failure_the_user_wants_repaired_is_fixed(red_repo):
    flow = red_repo.go("make the failing test pass", [MORE], [_write("test_app.py", "def test_old():\n    assert True\n")])
    assert len(red_repo.calls) == 2 and flow.end == "passed"


def test_a_red_check_on_a_green_start_is_the_turns_own(repo, monkeypatch):
    repo.go("add notes", [_write("app.py", "def f():\n    return 4\n")])  # green: now the start of the next turn is known
    repo.calls.clear()
    monkeypatch.setattr("rat.turn_verify.check_old_code", lambda *a, **k: pytest.fail("the start was green"))
    flow = repo.go("change f", [BREAK], [BREAK])
    assert flow.end == "failed" and len(repo.calls) == 2


def test_a_failure_nobody_can_name_is_not_excused_by_a_clean_copy(repo):
    """The clean copy may fail for a reason of its own, so without a named test it says nothing."""
    repo.eng.store.set_check_cmd(repo.root, "exit 3")
    assert repo.go("change f", [BREAK], [BREAK]).end == "failed" and len(repo.calls) == 2
