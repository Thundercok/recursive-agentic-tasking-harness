"""turn_verify.verify_outcome: this turn's own diff, the project check, and the hooks."""
from __future__ import annotations

import json
import subprocess
import threading
from pathlib import Path

import pytest

from rat import turn_verify
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import CheckResult, VerificationReport, failing_lines, failing_name
from rat.worktree import snapshot_tree


@pytest.fixture
def store(tmp_path: Path) -> WorkspaceStore:
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    p = tmp_path / "repo"
    p.mkdir()
    for cmd in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]):
        subprocess.run(["git", *cmd], cwd=p, check=True)
    (p / "a.txt").write_text("one\n")
    subprocess.run(["git", "add", "."], cwd=p, check=True)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=p, check=True)
    return p


def _outcome(diff: str = "", exit_code: int = 0, status: str = "verified") -> TurnOutcome:
    res = AgentResult(stdout="ok", stderr="", exit_code=exit_code, diff=diff, agent_name="claude")
    return TurnOutcome("t", res, VerificationReport(status=status), Path("raw"), "ans")


def _verify(store, repo, outcome, *, before=None, cancelled=False, mode="build", timeout=30.0, **kw):
    return turn_verify.verify_outcome(store, repo, outcome, "claude", mode, before, cancelled=cancelled, timeout=timeout,
                                      **kw)


def test_the_diff_is_only_what_this_turn_changed(store, repo) -> None:
    before = snapshot_tree(repo)
    (repo / "a.txt").write_text("two\n")
    out = _verify(store, repo, _outcome(diff="agent-reported junk"), before=before)
    assert "+two" in out.result.diff and "junk" not in out.result.diff


def test_outside_git_the_agents_diff_is_kept(store, tmp_path) -> None:
    plain = tmp_path / "plain"
    plain.mkdir()
    assert _verify(store, plain, _outcome(diff="x"), before=None).result.diff == "x"


def test_a_failing_check_rejects_the_turn_and_a_passing_one_keeps_it(store, repo) -> None:
    (repo / "a.txt").write_text("two\n")
    store.set_check_cmd(repo, "exit 1")
    out = _verify(store, repo, _outcome(diff="d"))
    assert out.verdict.status == "rejected" and out.check is not None and not out.check.passed
    store.set_check_cmd(repo, "true")
    out = _verify(store, repo, _outcome(diff="d"))
    assert out.verdict.status == "verified" and out.check.passed


@pytest.mark.parametrize("kw", [{"cancelled": True}, {"mode": "plan"}])
def test_the_check_is_skipped_when_cancelled_or_not_building(store, repo, kw) -> None:
    store.set_check_cmd(repo, "exit 1")
    assert _verify(store, repo, _outcome(diff="d"), **kw).check is None


def test_the_check_is_skipped_without_changes_or_after_a_failed_run(store, repo) -> None:
    store.set_check_cmd(repo, "exit 1")
    assert _verify(store, repo, _outcome(diff="")).check is None
    assert _verify(store, repo, _outcome(diff="d", exit_code=1)).check is None


# ── the whole turn, and what is said when no check ran ──────────────────────

def _changed_since(repo) -> str:
    tree = snapshot_tree(repo)
    (repo / "a.txt").write_text("two\n")
    return tree


def _last(store, repo, cmd: str, seconds: float, exit_code: int = 0) -> None:
    store.save_last_check(repo, CheckResult(cmd, exit_code, seconds, ""))


def test_a_later_attempt_that_changes_nothing_is_still_checked(store, repo) -> None:
    start = _changed_since(repo)
    store.set_check_cmd(repo, "true")
    out = _verify(store, repo, _outcome(), before=snapshot_tree(repo), turn_start=start)
    assert out.check is not None and out.changed and out.result.diff.strip() == ""


def test_the_snapshot_the_turn_started_from_is_kept(store, repo) -> None:
    start = _changed_since(repo)
    assert _verify(store, repo, _outcome(), before=start).start_tree == start


def test_a_changed_turn_without_a_check_is_low_not_verified(store, repo) -> None:
    out = _verify(store, repo, _outcome(), before=_changed_since(repo))
    assert (out.verdict.status, out.check, out.check_note) == ("low", None, "none")


def test_no_check_does_not_fire_on_verify_fail(store, repo) -> None:
    (repo / ".rat").mkdir()
    (repo / ".rat/hooks.json").write_text(json.dumps({"on_verify_fail": [{"cmd": "touch fired"}]}))
    before = _changed_since(repo)
    assert _verify(store, repo, _outcome(), before=before).verdict.status == "low"
    assert not (repo / "fired").exists()
    _verify(store, repo, _outcome(status="rejected"), before=before)
    assert (repo / "fired").exists()  # the hook file itself works


def test_off_is_its_own_note(store, repo) -> None:
    store.set_check_off(repo)
    assert _verify(store, repo, _outcome(diff="d")).check_note == "off"


def test_a_slow_check_is_not_run_again(store, repo) -> None:
    store.set_check_cmd(repo, "touch ran")
    _last(store, repo, "touch ran", 121)
    out = _verify(store, repo, _outcome(diff="d"))
    assert out.check is None and out.check_note == "slow 121" and not (repo / "ran").exists()


def test_slow_runs_on_a_busy_computer_do_not_turn_a_quick_check_off(store, repo) -> None:
    store.set_check_cmd(repo, "touch ran")
    for seconds in (114, 200, 200, 200, 200):
        _last(store, repo, "touch ran", seconds)
    assert _verify(store, repo, _outcome(diff="d")).check is not None and (repo / "ran").exists()


def test_a_check_that_stays_slow_is_turned_off(store, repo) -> None:
    store.set_check_cmd(repo, "touch ran")
    for seconds in (114, 200, 200, 200, 200, 201):
        _last(store, repo, "touch ran", seconds)
    assert _verify(store, repo, _outcome(diff="d")).check_note == "slow 201" and not (repo / "ran").exists()


def test_a_quick_run_of_another_command_does_not_keep_a_slow_check_on(store, repo) -> None:
    store.set_check_cmd(repo, "touch ran")
    _last(store, repo, "make old", 2)
    _last(store, repo, "touch ran", 200)
    assert _verify(store, repo, _outcome(diff="d")).check_note == "slow 200"


def test_a_result_kept_before_the_recent_times_counts_too(store, repo) -> None:
    store.set_check_cmd(repo, "touch ran")
    _last(store, repo, "touch ran", 114)
    f = store._project_dir(repo) / "last_check.json"
    f.write_text(json.dumps({k: v for k, v in json.loads(f.read_text()).items() if k != "recent"}))
    _last(store, repo, "touch ran", 200)
    assert _verify(store, repo, _outcome(diff="d")).check is not None


def test_another_command_is_run_even_when_the_last_one_was_slow(store, repo) -> None:
    store.set_check_cmd(repo, "true")
    _last(store, repo, "make old", 121)
    assert _verify(store, repo, _outcome(diff="d")).check is not None


def test_a_timeout_is_slow_when_the_check_never_passed_here(store, repo) -> None:
    store.set_check_cmd(repo, "sleep 20")
    out = _verify(store, repo, _outcome(diff="d"), timeout=0.5)
    assert out.check is None and out.check_note.startswith("slow") and out.verdict.status == "low"
    assert _verify(store, repo, _outcome(diff="d"), timeout=0.5).check_note.startswith("slow")


def test_a_timeout_after_a_quick_pass_is_a_failed_check(store, repo) -> None:
    store.set_check_cmd(repo, "sleep 20")
    _last(store, repo, "sleep 20", 2)
    for _ in range(2):  # the second attempt runs it again, although the first took the whole timeout
        out = _verify(store, repo, _outcome(diff="d"), timeout=0.5)
        assert out.check is not None and not out.check.passed


def test_a_cancel_during_the_check_is_not_a_failure(store, repo) -> None:
    store.set_check_cmd(repo, "sleep 20")
    stop = threading.Event()
    threading.Timer(0.3, stop.set).start()
    out = _verify(store, repo, _outcome(diff="d"), cancel_event=stop)
    assert out.check is None and out.check_note == "cancelled" and out.verdict.status != "rejected"
    assert store.load_last_check(repo) is None


def test_a_failed_hook_is_marked(store, repo) -> None:
    (repo / ".rat").mkdir()
    (repo / ".rat/hooks.json").write_text(json.dumps({"on_turn_complete": [{"cmd": "false"}]}))
    out = _verify(store, repo, _outcome(diff="d"))
    assert out.hook_failed and out.verdict.status == "rejected"


def test_an_answer_stays_verified(store, repo) -> None:
    out = _verify(store, repo, _outcome(), before=snapshot_tree(repo))
    assert out.verdict.status == "verified" and not out.changed and out.check_note == ""


def test_running_a_hanging_check_by_hand_does_not_turn_it_off(store, repo) -> None:
    from types import SimpleNamespace

    from rat.commands.cmd_changes import _cmd_check

    cmd = "test ! -f hang || sleep 20"
    store.set_check_cmd(repo, cmd)
    assert _verify(store, repo, _outcome(diff="d"), timeout=0.5).check.passed
    (repo / "hang").touch()
    assert _verify(store, repo, _outcome(diff="d"), timeout=0.5).check.timed_out
    ctx = SimpleNamespace(cwd=repo, engine=SimpleNamespace(store=store, cfg=SimpleNamespace(default_timeout=0.5)))
    _cmd_check("/check run", ctx)
    assert store.load_last_check(repo)["hang"]
    assert _verify(store, repo, _outcome(diff="d"), timeout=0.5).check.timed_out


def test_a_result_is_kept_for_the_files_it_judged(store, repo) -> None:
    red = CheckResult("make test", 2, 1.0, "FAILED tests/a.py::x")
    store.save_last_check(repo, red, "tree1")
    store.save_last_check(repo, CheckResult("make test", 0, 1.0, "ok"), "tree2")
    assert store.check_on_tree(repo, "make test", "tree1")["exit_code"] == 2
    assert store.check_on_tree(repo, "other", "tree1") is None and store.check_on_tree(repo, "make test", "") is None
    for n in range(20):
        store.save_last_check(repo, red, f"later{n}")
    assert store.check_on_tree(repo, "make test", "tree1") is None and len(store.load_last_check(repo)["trees"]) == 10


@pytest.mark.parametrize("tail, want", [
    ("F.\nFAILED tests/a.py::x[a b] - assert 1\n1 failed, 2 passed in 0.5s", {"FAILED tests/a.py::x[a b] - assert 1"}),
    ("ERROR tests/a.py - NameError: y", {"ERROR tests/a.py - NameError: y"}),
    ("FAIL: test_x (tests.test_a.T.test_x)\nTraceback", {"FAIL: test_x (tests.test_a.T.test_x)"}),
    ("--- FAIL: TestX (0.02s)\nFAIL", {"--- FAIL: TestX"}),
    ("test a::b ... FAILED\nok", {"test a::b ... FAILED"}),
    (" × src/a.test.ts > adds 12ms", {"× src/a.test.ts > adds"}),
    ("make: *** [test] Error 1", set()),
])
def test_failing_lines_leave_out_the_time(tail, want) -> None:
    assert failing_lines(tail) == want


@pytest.mark.parametrize("line, want", [
    ("FAILED tests/a.py::x[a b] - assert 1", "tests/a.py::x[a b]"), ("FAIL: test_x (a.T.test_x)", "test_x (a.T.test_x)"),
    ("--- FAIL: TestX", "TestX"), ("test a::b ... FAILED", "a::b"), ("× src/a.test.ts > adds", "src/a.test.ts > adds"),
    ("AssertionError", "AssertionError"),
])
def test_the_name_in_a_failing_line(line, want) -> None:
    assert failing_name(line) == want
