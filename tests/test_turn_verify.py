"""turn_verify.verify_outcome: this turn's own diff, the project check, and the hooks."""
from __future__ import annotations

import json
import os
import subprocess
import threading
from dataclasses import replace
from pathlib import Path

import pytest

from rat import turn_verify
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import CheckResult, VerificationReport, failing_lines, failing_name, run_check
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
    ("not ok 12 - adds 5ms\n    not ok 1 - inner\nok 13 - fine\n# not ok 9 - printed", {"not ok - adds 5ms", "not ok - inner"}),
    ("not ok 2 - later # TODO\nnot ok 3 - off # SKIP why\nnot ok 4 - has \\# TODO in it", {"not ok - has \\# TODO in it"}),
    ("not ok 1 - same\nnot ok 5 - same", {"not ok - same", "not ok - same (2)"}),
])
def test_failing_lines_leave_out_the_time(tail, want) -> None:
    assert failing_lines(tail) == want


@pytest.mark.parametrize("line, want", [
    ("FAILED tests/a.py::x[a b] - assert 1", "tests/a.py::x[a b]"), ("FAIL: test_x (a.T.test_x)", "test_x (a.T.test_x)"),
    ("--- FAIL: TestX", "TestX"), ("test a::b ... FAILED", "a::b"), ("× src/a.test.ts > adds", "src/a.test.ts > adds"),
    ("AssertionError", "AssertionError"), ("not ok - parses a - b", "parses a - b"),
])
def test_the_name_in_a_failing_line(line, want) -> None:
    assert failing_name(line) == want


# ── a project that never said which check to run ────────────────────────────

def _makefile(repo: Path, recipe: str) -> None:
    (repo / "Makefile").write_text(f"test:\n\t@{recipe}\n")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-qm", "make"], cwd=repo, check=True)


def test_first_code_change_adopts_and_runs_runnable_check_unless_off(store, repo) -> None:
    _makefile(repo, "touch checked")
    out = _verify(store, repo, _outcome(), before=_changed_since(repo))
    assert (repo / "checked").exists() and out.check.passed and out.verdict.status == "verified"
    assert store.get_check_cmd(repo) == "make test"
    (repo / "checked").unlink()
    store.set_check_off(repo)
    out = _verify(store, repo, _outcome(diff="d"))
    assert out.check_note == "off" and not (repo / "checked").exists() and store.get_check_cmd(repo) is None


def test_a_turn_that_changed_nothing_adopts_nothing(store, repo) -> None:
    _makefile(repo, "touch checked")
    _verify(store, repo, _outcome(), before=snapshot_tree(repo))
    _verify(store, repo, _outcome(diff="d"), mode="plan")
    assert store.get_check_cmd(repo) is None and not (repo / "checked").exists()


def test_a_found_check_that_fails_on_the_change_rejects_the_turn(store, repo) -> None:
    _makefile(repo, "grep -q one a.txt || { echo 'FAILED tests/test_a.py::test_one'; exit 1; }")
    out = _verify(store, repo, _outcome(), before=_changed_since(repo))
    assert out.verdict.status == "rejected" and not out.check.passed


def _package(repo: Path, command: str, monkeypatch, tmp_path: Path) -> None:
    """A node project whose `npm run test` runs `command`, with a stand-in npm."""
    (repo / "package.json").write_text(json.dumps({"scripts": {"test": command}}))
    npm = tmp_path / "bin" / "npm"
    npm.parent.mkdir()
    npm.write_text(f"#!/bin/sh\n{command}\n")
    npm.chmod(0o755)
    monkeypatch.setenv("PATH", f"{npm.parent}:{os.environ['PATH']}")


@pytest.mark.parametrize("command", ["no-such-test-runner", "echo '/x/python: No module named pytest'; exit 1"])
def test_a_found_check_whose_tools_are_missing_is_no_failure(store, repo, monkeypatch, tmp_path, command) -> None:
    _package(repo, command, monkeypatch, tmp_path)
    out = _verify(store, repo, _outcome(), before=_changed_since(repo))
    assert out.check is None and out.check_note.startswith("the check cannot run here: ")
    assert out.verdict.status == "low" and store.get_check_cmd(repo) is None


def test_missing_tools_in_a_worktree_copy_are_no_failure(store, repo, tmp_path) -> None:
    copy = tmp_path / "copy"
    copy.mkdir()
    store.set_check_cmd(repo, "./run-tests")
    out = _verify(store, repo, replace(_outcome(diff="d"), worktree_path=copy))
    assert out.check is None and out.check_note.startswith("the check cannot run here: ")
    assert store.get_check_cmd(repo) == "./run-tests"  # the user's own choice stays
    out = _verify(store, repo, _outcome(diff="d"))
    assert out.verdict.status == "rejected"  # in the user's folder it is their check that is broken


def _timed(monkeypatch, seconds: float, exit_code: int = 0, tail: str = "") -> list[str]:
    ran: list[str] = []
    monkeypatch.setattr(turn_verify, "run_check", lambda cmd, *a, **k: (
        ran.append(cmd) or CheckResult(cmd, exit_code, seconds, tail)))
    return ran


def test_a_slow_first_run_does_not_turn_a_found_check_off(store, repo, monkeypatch) -> None:
    _makefile(repo, "true")
    ran = _timed(monkeypatch, 200)  # a cold build
    for want in (1, 2, 2):  # the second run is warm: slow again, it is a slow check
        _verify(store, repo, _outcome(diff="d"))
        assert len(ran) == want


@pytest.mark.parametrize("seconds, blamed", [(90, False), (130, True)])
def test_a_found_check_that_was_red_already_is_not_blamed_on_the_turn(store, repo, monkeypatch, seconds, blamed) -> None:
    _makefile(repo, "true")
    red = "FAILED tests/test_a.py::test_old"
    _timed(monkeypatch, seconds, 1, red)
    monkeypatch.setattr(turn_verify, "check_old_code", lambda _w, _s, cmd, *a, **k: CheckResult(cmd, 1, seconds, red))
    out = _verify(store, repo, _outcome(), before=_changed_since(repo))
    assert (out.verdict.status == "rejected") is blamed


# ── a check that was red already, when the failing tests are far above the end of its output ─────────────────────────

BUN_EXIT = 'error: script "test" exited with code 1'


def _prints(repo: Path, *lines: str) -> None:
    (repo / "out.txt").write_text("\n".join(lines) + "\n")


def _red_turns(store, repo, first: list[str], second: list[str]) -> TurnOutcome:
    """A red turn that leaves the check printing `first`, then the outcome of one that makes it print `second`."""
    store.set_check_cmd(repo, "cat out.txt; exit 1")
    before = snapshot_tree(repo)
    _prints(repo, *first)
    assert _verify(store, repo, _outcome(), before=before).check_note == ""
    before = snapshot_tree(repo)
    assert store.check_on_tree(repo, "cat out.txt; exit 1", before)["in_copy"] is False
    _prints(repo, *second)
    (repo / "a.txt").write_text("two\n")
    return _verify(store, repo, _outcome(), before=before)


REST = [f"# line {n}" for n in range(40)] + [BUN_EXIT]


def test_a_new_failure_is_not_hidden_by_an_old_one_far_above_the_end(store, repo) -> None:
    out = _red_turns(store, repo, ["not ok 1 - old", "ok 2 - sum", *REST], ["not ok 1 - old", "not ok 2 - sum", *REST])
    assert out.verdict.status == "rejected" and out.check is not None


def test_an_old_failure_far_above_the_end_is_not_blamed_on_the_turn(store, repo) -> None:
    out = _red_turns(store, repo, ["not ok 1 - old", *REST], ["ok 1 - new", "not ok 2 - old", *REST])
    assert out.verdict.status == "low" and out.check_note == "the check already failed before this turn: old"


def test_a_result_kept_without_its_failing_tests_is_not_compared(store, repo) -> None:
    """An older RAT kept only the end of the output, where the failing tests may be missing."""
    store.save_last_check(repo, CheckResult("t", 1, 1.0, "x"), "tree1")
    f = store._project_dir(repo) / "last_check.json"
    kept = json.loads(f.read_text())
    del kept["trees"]["tree1"]["failing"]
    f.write_text(json.dumps(kept))
    assert store.check_on_tree(repo, "t", "tree1") is None


def test_a_logged_error_far_above_the_end_names_no_test(tmp_path) -> None:
    logged = run_check("echo 'ERROR: no route'; echo 'ERROR 12:01 lost'; echo '--- FAIL: TestX (0.02s)'; seq 40; exit 1", tmp_path)
    assert logged.failing_tests == {"--- FAIL: TestX"}


@pytest.mark.parametrize("end", [
    BUN_EXIT, "make: *** [Makefile:2: test] Error 1", "npm error code 1", "error Command failed with exit code 1.",
    " ELIFECYCLE  Command failed with exit code 1.",
])
@pytest.mark.parametrize("first, second, status", [
    ("a.ts(1,2): error TS1: x", "b.ts(3,4): error TS2: y", "rejected"),
    ("a.ts(1,2): error TS1: x", "a.ts(1,2): error TS1: x", "low"),
    ("$ tsc", "$ tsc", "rejected"),  # nothing says what failed
])
def test_the_runners_exit_message_does_not_make_two_failures_the_same(store, repo, end, first, second, status) -> None:
    out = _red_turns(store, repo, [first, end], [second, end])
    assert out.verdict.status == status
    assert status == "rejected" or out.check_note.endswith(first)
