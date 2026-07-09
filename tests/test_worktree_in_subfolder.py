"""A worktree made while RAT runs in a subfolder of the repo stays out of git status and turn diffs."""
from __future__ import annotations

import subprocess

from rat.worktree import capture_diff, cleanup_worktree, create_worktree


def test_subfolder_worktree_is_ignored(tmp_path):
    g = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True, text=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (tmp_path / "app").mkdir()
    (tmp_path / "app" / "m.py").write_text("x=1\n")
    g("add", ".")
    g("commit", "-qm", "i")
    wt = create_worktree(tmp_path / "app", "t1")
    try:
        assert g("status", "--short").stdout == ""
        assert capture_diff(tmp_path / "app") == ""
    finally:
        cleanup_worktree(wt)
