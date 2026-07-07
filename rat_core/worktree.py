"""Isolated git worktree management per task."""
from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class TaskWorktree:
    repo_root: Path
    path: Path
    branch: str


def create_worktree(repo_root: Path, task_id: str, base_ref: str = "HEAD", parent_dir: Path | None = None) -> TaskWorktree:
    """Create an isolated detached/branched git worktree for `task_id`."""
    safe_id = "".join(ch if ch.isalnum() or ch in ("-", "_") else "_" for ch in task_id)
    branch = f"rat-task/{safe_id}"
    base_dir = parent_dir if parent_dir is not None else (repo_root / ".rat_worktrees")
    base_dir.mkdir(parents=True, exist_ok=True)
    wt_path = base_dir / safe_id

    subprocess.run(
        ["git", "worktree", "add", "-b", branch, str(wt_path), base_ref],
        cwd=str(repo_root),
        check=True,
        capture_output=True,
        text=True,
    )
    return TaskWorktree(repo_root=repo_root, path=wt_path, branch=branch)


def capture_diff(workdir: Path) -> str:
    """Capture unified git diff (tracked + staged) inside `workdir`."""
    proc = subprocess.run(
        ["git", "diff", "HEAD"],
        cwd=str(workdir),
        capture_output=True,
        text=True,
        check=False,
    )
    return proc.stdout


def cleanup_worktree(wt: TaskWorktree, delete_branch: bool = True) -> None:
    """Remove the task worktree and optionally delete its temporary branch."""
    subprocess.run(
        ["git", "worktree", "remove", "--force", str(wt.path)],
        cwd=str(wt.repo_root),
        capture_output=True,
        text=True,
        check=False,
    )
    if wt.path.exists():
        shutil.rmtree(wt.path, ignore_errors=True)
    subprocess.run(
        ["git", "worktree", "prune"],
        cwd=str(wt.repo_root),
        capture_output=True,
        text=True,
        check=False,
    )
    if delete_branch:
        subprocess.run(
            ["git", "branch", "-D", wt.branch],
            cwd=str(wt.repo_root),
            capture_output=True,
            text=True,
            check=False,
        )
