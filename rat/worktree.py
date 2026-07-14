"""Isolated git worktree management per task."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

GIT_TIMEOUT_S = 120  # a git that waits on a lock, a prompt or a slow disk must not freeze the turn


def _run_git(cwd: Path, *args: str, env: dict[str, str] | None = None, check: bool = False) -> subprocess.CompletedProcess[str]:
    """Run git with no terminal input and a time limit. A timeout reads as exit code 124."""
    cmd = ["git", *args]
    try:
        proc = subprocess.run(
            cmd, cwd=str(cwd), env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
            check=False, timeout=GIT_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired:
        proc = subprocess.CompletedProcess(cmd, 124, "", f"git {' '.join(args[:2])} timed out after {GIT_TIMEOUT_S}s")
    if check and proc.returncode != 0:
        raise subprocess.CalledProcessError(proc.returncode, cmd, proc.stdout, proc.stderr)
    return proc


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
    if parent_dir is None:
        _exclude_from_git(repo_root, ".rat_worktrees/")  # any depth: RAT may run in a subfolder of the repo
    wt_path = base_dir / safe_id

    _run_git(repo_root, "worktree", "add", "-b", branch, str(wt_path), base_ref, check=True)
    return TaskWorktree(repo_root=repo_root, path=wt_path, branch=branch)


def repo_toplevel(workdir: Path) -> Path | None:
    """Root of the git work tree that holds `workdir` (it may be a subfolder), or None outside a repo."""
    proc = _run_git(workdir, "rev-parse", "--show-toplevel")
    top = proc.stdout.strip() if proc.returncode == 0 else ""
    return Path(top) if top else None


def _exclude_from_git(repo_root: Path, pattern: str) -> None:
    """Keep RAT's worktrees out of the user's `git status` and diffs via .git/info/exclude (never the tracked .gitignore)."""
    proc = _git(repo_root, "rev-parse", "--git-common-dir")
    if proc.returncode != 0 or not proc.stdout.strip():
        return
    git_dir = Path(proc.stdout.strip())
    if not git_dir.is_absolute():
        git_dir = repo_root / git_dir
    exclude = git_dir / "info" / "exclude"
    try:
        existing = exclude.read_text(encoding="utf-8") if exclude.exists() else ""
        if pattern not in existing.splitlines():
            exclude.parent.mkdir(parents=True, exist_ok=True)
            sep = "" if not existing or existing.endswith("\n") else "\n"
            exclude.write_text(f"{existing}{sep}{pattern}\n", encoding="utf-8")
    except OSError:
        pass


def capture_diff(workdir: Path) -> str:
    """Capture unified git diff (tracked, staged, and untracked) inside `workdir`."""
    snap = snapshot_tree(workdir)
    if snap is not None:
        base = "HEAD" if _git(workdir, "rev-parse", "--verify", "HEAD").returncode == 0 else "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
        return diff_between(workdir, base, snap)
    return _git(workdir, *_DIFF_ARGS, "HEAD").stdout


def cleanup_worktree(wt: TaskWorktree, delete_branch: bool = True) -> None:
    """Remove the task worktree and optionally delete its temporary branch."""
    _run_git(wt.repo_root, "worktree", "remove", "--force", str(wt.path))
    if wt.path.exists():
        shutil.rmtree(wt.path, ignore_errors=True)
    _run_git(wt.repo_root, "worktree", "prune")
    if delete_branch:
        _run_git(wt.repo_root, "branch", "-D", wt.branch)


def _git(workdir: Path, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess[str]:
    """Run git with byte-exact I/O. text=True would turn CRLF into LF in diffs, so they could never be re-applied."""
    try:
        proc = subprocess.run(
            ["git", *args],
            cwd=str(workdir),
            input=stdin.encode("utf-8", "surrogateescape") if stdin is not None else None,
            stdin=subprocess.DEVNULL if stdin is None else None,
            capture_output=True,
            check=False,
            timeout=GIT_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(["git", *args], 124, "", f"git {' '.join(args[:2])} timed out after {GIT_TIMEOUT_S}s")
    return subprocess.CompletedProcess(
        proc.args, proc.returncode, proc.stdout.decode("utf-8", "surrogateescape"), proc.stderr.decode("utf-8", "replace")
    )


def git_toplevel(workdir: Path) -> Path | None:
    """The repo's top folder when `workdir` is inside a git work tree (a subfolder too), else None."""
    proc = _git(workdir, "rev-parse", "--show-toplevel")
    top = proc.stdout.strip()
    return Path(top) if proc.returncode == 0 and top else None


def snapshot_tree(workdir: Path) -> str | None:
    """Return a git tree SHA capturing tracked and untracked files as they are now.

    Uses a temporary index file so the user's working tree and `.git/index` are never modified.
    Returns None outside a git repository.
    """
    if _git(workdir, "rev-parse", "--is-inside-work-tree").returncode != 0:
        return None
    fd, tmp_index = tempfile.mkstemp(prefix="rat-idx-")
    os.close(fd)
    # Remove empty file so git creates a valid index from scratch.
    Path(tmp_index).unlink(missing_ok=True)
    env = dict(os.environ, GIT_INDEX_FILE=tmp_index)
    try:
        if _git(workdir, "rev-parse", "--verify", "HEAD").returncode == 0:
            _run_git(workdir, "read-tree", "HEAD", env=env)
        add_proc = _run_git(workdir, "add", "-A", env=env)
        if add_proc.returncode != 0:
            return None
        tree_proc = _run_git(workdir, "write-tree", env=env)
        if tree_proc.returncode != 0:
            return None
        return tree_proc.stdout.strip() or None
    finally:
        Path(tmp_index).unlink(missing_ok=True)


# A diff RAT stores must re-apply with `git apply` whatever the user's git config says: diff.noprefix,
# diff.external, diff.relative, mnemonicPrefix or color.diff=always each produced diffs /undo couldn't reverse
# and the change ledger couldn't read. core.quotePath=false keeps names like "ghi_chú.md" readable: quoted as
# "b/ghi_ch\303\272.md" they were left out of the ledger, /open and the patch view.
_DIFF_ARGS = ("-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative",
              "--src-prefix=a/", "--dst-prefix=b/", "-M")


def diff_between(workdir: Path, before: str, after: str) -> str:
    """Unified diff of what changed between two snapshots (excludes changes that predate `before`).

    Binary files appear as one `Binary files ... differ` line, not base85 blobs, so the diff stays small.
    """
    return _git(workdir, *_DIFF_ARGS, before, after).stdout


def _drop_binary_stanzas(patch: str) -> str:
    """Remove per-file sections that only say `Binary files ... differ`; git can't reverse-apply them."""
    parts = re.split(r"(?m)^(?=diff --git )", patch)
    return "".join(p for p in parts if not re.search(r"(?m)^Binary files .* differ$", p))


def undo_patch(workdir: Path, patch: str, apply: bool = False) -> tuple[bool, str]:
    """Reverse-apply `patch`. With apply=False only checks. Returns (ok, git message).

    Handles modified, created, deleted, and renamed files.
    Fails (ok=False) when the files changed since the patch was made, so unrelated edits are never discarded.
    """
    patch = _drop_binary_stanzas(patch)
    if not patch.strip():
        return False, "nothing to undo"
    args = ["apply", "-R"]
    check = _git(workdir, *args, "--check", "-", stdin=patch)
    if check.returncode != 0:
        return False, check.stderr.strip() or "patch no longer applies cleanly"
    if not apply:
        return True, ""
    done = _git(workdir, *args, "-", stdin=patch)
    return done.returncode == 0, done.stderr.strip()


_TASK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")


def _stored_diff(fp: Path) -> str | None:
    import json

    try:
        d = json.loads(fp.read_text(encoding="utf-8", errors="surrogateescape"))
    except (OSError, ValueError):
        return None
    diff = d.get("diff") if isinstance(d, dict) else None
    return diff if isinstance(diff, str) and diff.strip() else None


def find_recorded_diff(raw_dir: Path, patch: str, task_id: str | None = None, scan_limit: int = 500) -> str | None:
    """The full diff of a recorded run that `patch` comes from, or None.

    Web undo must only reverse what a RAT run wrote, never an arbitrary patch from a request. Clients see run
    diffs cut at a size cap, so `patch` may be a prefix: the stored diff is returned whole, which also makes
    long diffs undoable. With `task_id`, only that run's record is checked; otherwise the newest records are."""
    if not patch.strip() or not raw_dir.is_dir():
        return None
    if task_id:
        if not _TASK_ID_RE.match(task_id):
            return None
        files = [raw_dir / f"{task_id}.json"]
    else:
        try:
            files = sorted(raw_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:scan_limit]
        except OSError:
            return None
    for fp in files:
        stored = _stored_diff(fp) if fp.is_file() else None
        if stored is not None and stored.startswith(patch):
            return stored
    return None
