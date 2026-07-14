"""File names with spaces: turn card, /open N and /open read the right path from a git diff."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat.commands.open_file import changed_files, diff_first_lines, resolve_numbered_target
from rat.ui.text import _diff_changed_files, diff_file_stats
from rat.worktree import capture_diff


def test_header_paths():
    from rat.ui.text import diff_git_path

    assert diff_git_path("diff --git a/my notes.md b/my notes.md") == "my notes.md"
    assert diff_git_path("diff --git a/a b.txt b/a b.txt") == "a b.txt"
    assert diff_git_path("diff --git a/old name.md b/new name.md") == "new name.md"
    assert diff_git_path("diff --git a/src/x.py b/src/x.py") == "src/x.py"


def test_open_and_card_with_space_in_name(tmp_path: Path):
    g = lambda *a: subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True)  # noqa: E731
    g("init", "-q")
    g("config", "user.email", "a@b")
    g("config", "user.name", "a")
    (tmp_path / "my notes.md").write_text("one\n")
    g("add", ".")
    g("commit", "-qm", "x")
    (tmp_path / "my notes.md").write_text("one\ntwo\n")
    diff = capture_diff(tmp_path)
    assert diff_file_stats(diff) == [("my notes.md", 1, 0)]
    assert _diff_changed_files(diff) == ["my notes.md"]
    assert diff_first_lines(diff) == {"my notes.md": 1}
    assert resolve_numbered_target("1", diff, tmp_path) == ("my notes.md:1", None)
    assert changed_files(diff, tmp_path) == ["my notes.md"]
