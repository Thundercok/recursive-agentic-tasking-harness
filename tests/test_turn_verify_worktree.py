"""In worktree mode the turn keeps the agent's worktree diff, so /apply has something to apply."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat import turn_verify
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import VerificationReport
from rat.worktree import capture_diff, cleanup_worktree, create_worktree, snapshot_tree


def test_worktree_diff_survives(tmp_path: Path):
    repo = tmp_path / "repo"
    repo.mkdir()
    g = lambda *a: subprocess.run(["git", *a], cwd=repo, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (repo / "a.py").write_text("x=1\n")
    g("add", ".")
    g("commit", "-qm", "i")
    before = snapshot_tree(repo)
    wt = create_worktree(repo, "t1")
    try:
        (wt.path / "a.py").write_text("x=2\n")
        diff = capture_diff(wt.path)
        assert "+x=2" in diff
        res = AgentResult(stdout="", stderr="", exit_code=0, diff=diff, agent_name="claude")
        out = TurnOutcome("t1", res, VerificationReport(status="verified"), Path("raw"), "",
                          worktree_path=wt.path, worktree_branch=wt.branch)
        store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
        got = turn_verify.verify_outcome(store, repo, out, "claude", "build", before, cancelled=False, timeout=30.0)
        assert got.result.diff == diff
    finally:
        cleanup_worktree(wt)
