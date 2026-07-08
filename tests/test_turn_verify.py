"""turn_verify.verify_outcome: this turn's own diff, the project check, and the hooks."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from rat import turn_verify
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import VerificationReport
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


def _verify(store, repo, outcome, *, before=None, cancelled=False, mode="build"):
    return turn_verify.verify_outcome(store, repo, outcome, "claude", mode, before, cancelled=cancelled, timeout=30.0)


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
