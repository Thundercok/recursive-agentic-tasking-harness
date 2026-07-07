"""/open: candidate files and editor command construction."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat_core.commands.open_file import changed_files, editor_command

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
    assert editor_command("rat_core/ui.py:42", tmp_path) == ["nvim", "+42", "rat_core/ui.py"]
    assert editor_command("rat_core/ui.py", tmp_path) == ["nvim", "rat_core/ui.py"]


def test_no_editor_uses_macos_open(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("VISUAL", raising=False)
    monkeypatch.delenv("EDITOR", raising=False)
    assert editor_command("notes.md:3", tmp_path) == ["open", "notes.md"]
