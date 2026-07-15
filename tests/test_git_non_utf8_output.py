"""A diff holding a Windows-1252 byte (0x93) must not crash the readers of git output."""
from __future__ import annotations

import subprocess

from rat import worktree


def _repo(tmp_path):
    g = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "t")
    (tmp_path / "f.txt").write_bytes(b"a\n")
    g("add", ".")
    g("commit", "-qm", "i")
    (tmp_path / "f.txt").write_bytes(b"a \x93quoted\x94\n")
    return tmp_path


def test_run_git_survives_non_utf8_diff(tmp_path):
    repo = _repo(tmp_path)
    proc = worktree._run_git(repo, "diff", "--no-color")
    assert proc.returncode == 0 and "quoted" in proc.stdout


def test_radar_dirty_hunks_survive_non_utf8(tmp_path):
    from rat import token_diet_radar

    repo = _repo(tmp_path)
    assert token_diet_radar._git_dirty_hunks(repo) == {"f.txt": [(1, 1)]}


def test_dock_git_changes_survive_non_utf8(tmp_path):
    from rat.ui import dock

    repo = _repo(tmp_path)
    assert dock._git_changes(repo) == (1, 1, 1)
