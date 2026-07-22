"""Tests for post-turn untracked / suspect-trash file auditing."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat.adapters.claude_code import _format_untracked_audit
from rat.worktree import audit_new_untracked, is_suspect_trash, list_untracked_files


def _git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=str(cwd), capture_output=True, text=True, check=True)


def _init_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test")
    (repo / "README.md").write_text("hi\n", encoding="utf-8")
    _git(repo, "add", "README.md")
    _git(repo, "commit", "-m", "init")
    return repo


def test_list_untracked_files_in_and_out_of_git(tmp_path: Path) -> None:
    assert list_untracked_files(tmp_path) == set()
    repo = _init_repo(tmp_path)
    (repo / ".gitignore").write_text("*.ignored\n", encoding="utf-8")
    (repo / "a.ignored").write_text("x\n", encoding="utf-8")
    (repo / "new_file.py").write_text("print(1)\n", encoding="utf-8")
    found = list_untracked_files(repo)
    assert "new_file.py" in found
    assert "a.ignored" not in found


def test_is_suspect_trash_patterns() -> None:
    assert is_suspect_trash("notes.tmp")
    assert is_suspect_trash("dir/out.bak")
    assert is_suspect_trash("scratch_run.py")
    assert is_suspect_trash("tmp/helper.py")
    assert is_suspect_trash("tmp_check.py")
    assert is_suspect_trash("debug_dump.json")
    assert not is_suspect_trash("rat/worktree.py")
    assert not is_suspect_trash("tests/test_branch_command.py")


def test_audit_new_untracked_and_format() -> None:
    before = {"existing.tmp"}
    after = {"existing.tmp", "feature.py", "leftover.bak", "tmp/notes.md"}
    new_files, trash_files = audit_new_untracked(before, after)
    assert new_files == ["feature.py", "leftover.bak", "tmp/notes.md"]
    assert trash_files == ["leftover.bak", "tmp/notes.md"]

    note, trace = _format_untracked_audit(new_files, trash_files)
    assert "suspect trash" in note
    assert "leftover.bak" in note
    assert trace == [{"tool": "rat_audit", "new_untracked": new_files, "suspect_trash": trash_files}]

    clean_note, clean_trace = _format_untracked_audit([], [])
    assert clean_note == ""
    assert clean_trace == []
