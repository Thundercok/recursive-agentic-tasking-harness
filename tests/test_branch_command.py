"""Tests for /branch command, detached worktrees, and non-main UI highlight."""
from __future__ import annotations

import subprocess
from pathlib import Path
from types import SimpleNamespace

from rat.commands.cmd_changes import _cmd_branch
from rat.ui.dock import _dock_repo_row
from rat.worktree import cleanup_worktree, create_worktree


def _git(cwd: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=True,
    )
    return proc.stdout.strip()


def _init_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test")
    (repo / "a.txt").write_text("hello\n", encoding="utf-8")
    _git(repo, "add", "a.txt")
    _git(repo, "commit", "-m", "init")
    return repo


def test_branch_command_lists_and_switches(tmp_path: Path, capsys) -> None:
    repo = _init_repo(tmp_path)
    _git(repo, "checkout", "-b", "other")
    ctx = SimpleNamespace(cwd=repo)

    res = _cmd_branch("/branch", ctx)
    out = capsys.readouterr().out
    assert res is not None
    assert "other" in out
    assert "not on main" in out

    res = _cmd_branch("/branch main", ctx)
    out = capsys.readouterr().out
    assert res is not None
    assert _git(repo, "rev-parse", "--abbrev-ref", "HEAD") == "main"
    assert "switched to branch" in out

    res = _cmd_branch("/branch", ctx)
    out = capsys.readouterr().out
    assert "not on main" not in out


def test_create_worktree_detached_creates_no_branch(tmp_path: Path) -> None:
    repo = _init_repo(tmp_path)
    before = _git(repo, "branch", "--format=%(refname:short)").splitlines()
    wt = create_worktree(repo, "task-123")
    try:
        assert wt.branch == ""
        after = _git(repo, "branch", "--format=%(refname:short)").splitlines()
        assert after == before
        assert _git(wt.path, "rev-parse", "--abbrev-ref", "HEAD") == "HEAD"
    finally:
        cleanup_worktree(wt)
    assert not wt.path.exists()


def test_dock_repo_row_flags_non_main_branch(tmp_path: Path) -> None:
    repo = _init_repo(tmp_path)
    main_row = _dock_repo_row(repo)
    assert "⎇ main" in main_row
    assert " !" not in main_row

    _git(repo, "checkout", "-b", "side-branch")
    side_row = _dock_repo_row(repo)
    assert "⎇ side-branch !" in side_row


def test_branch_with_a_path_never_discards_uncommitted_edits(tmp_path: Path, capsys) -> None:
    repo = _init_repo(tmp_path)
    (repo / "a.txt").write_text("my unsaved work\n", encoding="utf-8")
    ctx = SimpleNamespace(cwd=repo)
    for target in (".", "a.txt", "--force"):
        _cmd_branch(f"/branch {target}", ctx)
        out = capsys.readouterr().out
        assert "switched to branch" not in out
        assert (repo / "a.txt").read_text(encoding="utf-8") == "my unsaved work\n"
