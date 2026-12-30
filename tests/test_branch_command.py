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


def test_branch_goes_to_a_tag_or_a_commit_detached(tmp_path: Path, capsys) -> None:
    repo = _init_repo(tmp_path)
    first = _git(repo, "rev-parse", "HEAD")
    _git(repo, "tag", "v1")
    (repo / "a.txt").write_text("two\n", encoding="utf-8")
    _git(repo, "commit", "-qam", "two")
    ctx = SimpleNamespace(cwd=repo)

    _cmd_branch("/branch v1", ctx)
    out = capsys.readouterr().out
    assert _git(repo, "rev-parse", "HEAD") == first and _git(repo, "rev-parse", "--abbrev-ref", "HEAD") == "HEAD"
    assert "failed" not in out and "detached" in out and "v1" in out

    _cmd_branch("/branch main", ctx)
    capsys.readouterr()
    _cmd_branch(f"/branch {first[:8]}", ctx)
    out = capsys.readouterr().out
    assert _git(repo, "rev-parse", "HEAD") == first and "detached" in out
    assert _git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/").splitlines() == ["main"]  # no branch made

    _cmd_branch("/branch main", ctx)
    assert _git(repo, "rev-parse", "--abbrev-ref", "HEAD") == "main"
    assert "switched to branch" in capsys.readouterr().out


def test_branch_of_a_remote_branch_still_makes_the_local_one(tmp_path: Path, capsys) -> None:
    origin = _init_repo(tmp_path)
    _git(origin, "branch", "feature")
    clone = tmp_path / "clone"
    _git(tmp_path, "clone", "-q", str(origin), str(clone))
    _cmd_branch("/branch feature", SimpleNamespace(cwd=clone))
    assert _git(clone, "rev-parse", "--abbrev-ref", "HEAD") == "feature"
    assert "switched to branch" in capsys.readouterr().out


def test_branch_with_a_name_that_is_nothing_says_why(tmp_path: Path, capsys) -> None:
    repo = _init_repo(tmp_path)
    _cmd_branch("/branch nope", SimpleNamespace(cwd=repo))
    out = capsys.readouterr().out
    assert "failed" in out and _git(repo, "rev-parse", "--abbrev-ref", "HEAD") == "main"
