"""/open: candidate files and editor command construction."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat.commands.open_file import changed_files, diff_first_lines, editor_command, editor_command_many

_DIFF = "diff --git a/src/a.py b/src/a.py\n--- a/src/a.py\n+++ b/src/a.py\n@@ -1 +1 @@\n-x\n+y\n"


def test_last_turn_diff_wins_and_missing_files_are_dropped(tmp_path: Path) -> None:
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "a.py").write_text("y")
    assert changed_files(_DIFF, tmp_path) == ["src/a.py"]
    assert changed_files(_DIFF.replace("a.py", "gone.py"), tmp_path) == []


def test_falls_back_to_git_status(tmp_path: Path) -> None:
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / "new.txt").write_text("hi")
    assert changed_files("", tmp_path) == ["new.txt"]


def test_editor_gets_line_number_for_vi_family(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("VISUAL", raising=False)
    monkeypatch.setenv("EDITOR", "nvim")
    assert editor_command("rat/ui.py:42", tmp_path) == ["nvim", "+42", "rat/ui.py"]
    assert editor_command("rat/ui.py", tmp_path) == ["nvim", "rat/ui.py"]


def test_no_editor_uses_macos_open(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("VISUAL", raising=False)
    monkeypatch.delenv("EDITOR", raising=False)
    monkeypatch.setattr("sys.platform", "darwin")
    assert editor_command("notes.md:3", tmp_path) == ["open", "notes.md"]


def test_diff_first_lines_and_many(tmp_path: Path, monkeypatch) -> None:
    diff = "diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -10,2 +42,3 @@\n+x\n"
    assert diff_first_lines(diff) == {"a.py": 42}
    monkeypatch.delenv("VISUAL", raising=False)
    monkeypatch.setenv("EDITOR", "nvim")
    assert editor_command_many(["a.py", "b.py"], tmp_path, first_line=42) == ["nvim", "+42", "a.py", "b.py"]
