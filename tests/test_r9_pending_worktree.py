"""A /bg result waiting for /apply survives a restart of rat, and /apply after the restart clears it."""
from __future__ import annotations

from pathlib import Path

from rat.config import WakeupConfig
from rat.session import SessionManager
from rat.store import WorkspaceStore


def test_pending_worktree_survives_restart(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    cfg = WakeupConfig(state_dir=tmp_path / "s")
    wt = tmp_path / "wt"
    wt.mkdir()
    SessionManager(WorkspaceStore(cfg)).set_last_worktree(proj, "c1", wt, "rat-task/x", "diff --git a/a b/a\n")

    again = SessionManager(WorkspaceStore(cfg))  # a new rat process
    got = again.get_last_worktree(proj, "c1")
    assert got is not None and got[1] == "rat-task/x" and got[2].startswith("diff --git")
    again.clear_last_worktree(proj, "c1", remove=False)
    assert SessionManager(WorkspaceStore(cfg)).get_last_worktree(proj, "c1") is None
    assert SessionManager(WorkspaceStore(cfg)).get_last_worktree(proj, "other") is None
