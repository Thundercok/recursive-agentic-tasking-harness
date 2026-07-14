"""Worktree turns run the project's hooks: .rat/ is untracked, so they are read from the project, run in the worktree."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat import turn_verify
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.hooks import add_hook
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import VerificationReport
from rat.worktree import cleanup_worktree, create_worktree, snapshot_tree


def test_failing_hook_rejects_a_worktree_turn(tmp_path: Path, monkeypatch):
    repo = tmp_path / "repo"
    repo.mkdir()
    g = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (repo / ".gitignore").write_text(".rat/\n")
    (repo / "a.py").write_text("x=1\n")
    g("add", ".")
    g("commit", "-qm", "i")
    add_hook(repo, "on_turn_complete", "pwd > \"$RAT_TEST_OUT\"; exit 1", name="lint")
    before = snapshot_tree(repo)
    wt = create_worktree(repo, "t1")
    out_file = tmp_path / "hook_cwd.txt"
    try:
        (wt.path / "a.py").write_text("x=2\n")
        res = AgentResult(stdout="", stderr="", exit_code=0, diff="diff --git a/a.py b/a.py\n", agent_name="claude")
        out = TurnOutcome("t1", res, VerificationReport(status="verified"), Path("raw"), "",
                          worktree_path=wt.path, worktree_branch=wt.branch)
        store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
        monkeypatch.setenv("RAT_TEST_OUT", str(out_file))
        got = turn_verify.verify_outcome(store, repo, out, "claude", "build", before, cancelled=False, timeout=30.0)
        assert got.verdict.status == "rejected"
        assert Path(out_file.read_text().strip()).resolve() == wt.path.resolve()  # the hook ran in the worktree
    finally:
        cleanup_worktree(wt)
