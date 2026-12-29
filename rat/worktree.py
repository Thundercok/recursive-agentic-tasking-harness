"""Isolated git worktree management per task."""
from __future__ import annotations

import os
import re
import shutil
import signal
import subprocess
import tempfile
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

GIT_TIMEOUT_S = 120  # a git that waits on a lock, a prompt or a slow disk must not freeze the turn
MAX_DIFF_BYTES = 2 * 1024 * 1024  # cap stored diffs so huge archives can't OOM or bloat raw/
BIG_DIFF_BYTES = 256 * 1024  # diffs over 256 KB are stored once in raw/diff-<sha12>.patch


def _run_git(cwd: Path, *args: str, env: dict[str, str] | None = None, check: bool = False) -> subprocess.CompletedProcess[str]:
    """Run git with no terminal input and a time limit. A timeout reads as exit code 124."""
    cmd = ["git", *args]
    try:
        proc = subprocess.run(
            cmd, cwd=str(cwd), env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
            errors="replace", check=False, timeout=GIT_TIMEOUT_S,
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
    """Create an isolated detached git worktree for `task_id` without creating a new branch."""
    safe_id = "".join(ch if ch.isalnum() or ch in ("-", "_") else "_" for ch in task_id)
    base_dir = parent_dir if parent_dir is not None else (repo_root / ".rat_worktrees")
    base_dir.mkdir(parents=True, exist_ok=True)
    if parent_dir is None:
        _exclude_from_git(repo_root, ".rat_worktrees/")  # any depth: RAT may run in a subfolder of the repo
    wt_path = base_dir / safe_id

    if base_ref == "HEAD" and has_commit(repo_root) is False:
        raise RuntimeError("This git repository has no commit yet, and a worktree needs one to branch from: "
                           "commit once, then try again.")
    proc = _run_git(repo_root, "worktree", "add", "--detach", str(wt_path), base_ref)
    if proc.returncode != 0:
        why = (proc.stderr.strip().splitlines() or [f"exit {proc.returncode}"])[-1]
        raise RuntimeError(f"Could not create a worktree for this task: {why}")
    return TaskWorktree(repo_root=repo_root, path=wt_path, branch="")


def has_commit(workdir: Path) -> bool | None:
    """True when the repo holding `workdir` has a HEAD commit, False when it has none (a fresh `git init`),
    None when git could not tell (not a repo, or it timed out)."""
    code = _run_git(workdir, "rev-parse", "--verify", "-q", "HEAD^{commit}").returncode
    return True if code == 0 else (False if code == 1 else None)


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
    return _git(workdir, *_DIFF_ARGS, "HEAD", max_bytes=MAX_DIFF_BYTES).stdout


def cleanup_worktree(wt: TaskWorktree, delete_branch: bool = True) -> None:
    """Remove the task worktree and optionally delete its temporary branch."""
    _run_git(wt.repo_root, "worktree", "remove", "--force", str(wt.path))
    if wt.path.exists():
        shutil.rmtree(wt.path, ignore_errors=True)
    _run_git(wt.repo_root, "worktree", "prune")
    if delete_branch and wt.branch:
        _run_git(wt.repo_root, "branch", "-D", wt.branch)


def _kill_proc(proc: subprocess.Popen[bytes]) -> None:
    """Terminate a process and its children on POSIX so pipes cannot stay open."""
    if os.name == "posix":
        try:
            os.killpg(proc.pid, signal.SIGKILL)
            return
        except OSError:
            pass
    try:
        proc.kill()
    except OSError:
        pass


def ref_state(workdir: Path) -> dict[str, str] | None:
    """Branches, tags and HEAD, each with its commit; None when git cannot tell."""
    refs = _run_git(workdir, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags")
    if refs.returncode != 0:
        return None
    state = dict(line.rsplit(" ", 1) for line in refs.stdout.splitlines() if " " in line)
    head = _run_git(workdir, "rev-parse", "--verify", "-q", "HEAD^{commit}")
    return state | ({"HEAD": head.stdout.strip()} if head.returncode == 0 else {})


def ref_damage(workdir: Path, before: dict[str, str] | None) -> str:
    """What happened to git since `before` that needs the user's yes: a branch or tag that is gone, or a new merge
    commit. "" when nothing did. Not seen: a merge that only moves a branch forward."""
    now = ref_state(workdir) if before is not None else None
    if before is None or now is None:
        return ""
    for ref in before:
        kind, _, name = ref.removeprefix("refs/").partition("/")
        if name and ref not in now:
            return f"{'branch' if kind == 'heads' else 'tag'} {name} is gone"
    if "HEAD" not in now:
        return ""
    # a merge that a branch, a tag or a remote had already is not one that was made now
    merges = _run_git(workdir, "rev-list", "--merges", "-n1", "HEAD", "--not", "--remotes", *sorted(set(before.values())))
    return "a merge commit was made" if merges.returncode == 0 and merges.stdout.strip() else ""


def _git(
    workdir: Path, *args: str, stdin: str | None = None, max_bytes: int | None = None,
) -> subprocess.CompletedProcess[str]:
    """Run git with byte-exact I/O. text=True would turn CRLF into LF in diffs, so they could never be re-applied."""
    if max_bytes is not None and stdin is None:
        timed_out = threading.Event()
        try:
            proc = subprocess.Popen(
                ["git", *args],
                cwd=str(workdir),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=(os.name == "posix"),
            )
            timer = threading.Timer(GIT_TIMEOUT_S, lambda: (timed_out.set(), _kill_proc(proc)))
            timer.start()
            try:
                assert proc.stdout is not None and proc.stderr is not None
                chunks: list[bytes] = []
                read_so_far = 0
                truncated = False
                while read_so_far <= max_bytes:
                    chunk = proc.stdout.read(min(65536, max_bytes + 1 - read_so_far))
                    if not chunk:
                        break
                    chunks.append(chunk)
                    read_so_far += len(chunk)
                if timed_out.is_set():
                    proc.wait(timeout=5)
                    return subprocess.CompletedProcess(
                        ["git", *args], 124, "", f"git {' '.join(args[:2])} timed out after {GIT_TIMEOUT_S}s"
                    )
                if read_so_far > max_bytes:
                    truncated = True
                    proc.terminate()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        _kill_proc(proc)
                        proc.wait(timeout=5)
                    stderr_b = b""
                    rc = 0
                else:
                    _, stderr_b = proc.communicate(timeout=GIT_TIMEOUT_S)
                    rc = proc.returncode
            finally:
                timer.cancel()
            if timed_out.is_set():
                return subprocess.CompletedProcess(
                    ["git", *args], 124, "", f"git {' '.join(args[:2])} timed out after {GIT_TIMEOUT_S}s"
                )
            out_b = b"".join(chunks)
            if truncated:
                out_b = out_b[:max_bytes]
                nl = out_b.rfind(b"\n")
                if nl > 0:
                    out_b = out_b[:nl + 1]
                out_s = out_b.decode("utf-8", "surrogateescape") + f"... (diff truncated at {max_bytes} bytes)\n"
            else:
                out_s = out_b.decode("utf-8", "surrogateescape")
            return subprocess.CompletedProcess(["git", *args], rc, out_s, stderr_b.decode("utf-8", "replace"))
        except subprocess.TimeoutExpired:
            _kill_proc(proc)
            proc.wait(timeout=5)
            return subprocess.CompletedProcess(
                ["git", *args], 124, "", f"git {' '.join(args[:2])} timed out after {GIT_TIMEOUT_S}s"
            )
        except OSError as exc:
            return subprocess.CompletedProcess(["git", *args], 127, "", str(exc))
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


@dataclass(frozen=True)
class BranchState:
    head: str  # "" when detached
    upstream: str
    ahead: int
    behind: int
    dirty: bool  # something is not committed; an untracked file counts

    @property
    def only_ahead(self) -> bool:
        """A plain push is all there is to do: every change is committed and the upstream has nothing new."""
        return not self.dirty and self.ahead > 0 and self.behind == 0


def branch_state(workdir: Path) -> BranchState | None:
    """The branch next to its upstream, as git last saw it; None when git cannot tell."""
    status = _git(workdir, "status", "--porcelain=v2", "--branch")
    if status.returncode != 0:
        return None
    info, dirty = {}, False
    for line in status.stdout.splitlines():
        if line.startswith("# branch."):
            name, _, value = line[len("# branch."):].partition(" ")
            info[name] = value
        elif not line.startswith("# "):
            dirty = True
    ahead, _, behind = info.get("ab", "+0 -0").partition(" ")
    head = info.get("head", "")
    return BranchState("" if head == "(detached)" else head, info.get("upstream", ""), int(ahead), -int(behind), dirty)


def git_toplevel(workdir: Path) -> Path | None:
    """The repo's top folder when `workdir` is inside a git work tree (a subfolder too), else None."""
    proc = _git(workdir, "rev-parse", "--show-toplevel")
    top = proc.stdout.strip()
    return Path(top) if proc.returncode == 0 and top else None


_TRASH_SUFFIXES: tuple[str, ...] = (
    ".tmp", ".bak", ".orig", ".rej", ".swp", ".swo", ".log", ".out", ".pid", "~",
)
_TRASH_NAME_PARTS: tuple[str, ...] = (
    "scratch", "debug", "trash", "junk", ".ds_store",
)
_TRASH_DIRS: frozenset[str] = frozenset({"tmp", "temp", "scratch", "trash", "junk"})


def list_untracked_files(workdir: Path) -> set[str]:
    """Return relative paths of untracked non-ignored files in `workdir` (empty outside git)."""
    proc = _git(workdir, "ls-files", "--others", "--exclude-standard", "-z")
    if proc.returncode != 0 or not proc.stdout:
        return set()
    return {p for p in proc.stdout.split("\0") if p}


def is_suspect_trash(rel_path: str) -> bool:
    """True when `rel_path` matches common leftover, temp, or scratch file patterns."""
    low = rel_path.lower().replace("\\", "/")
    parts = [p for p in low.split("/") if p]
    if not parts:
        return False
    name = parts[-1]
    if name.endswith(_TRASH_SUFFIXES):
        return True
    if any(tok in name for tok in _TRASH_NAME_PARTS):
        return True
    if name.startswith(("tmp_", "tmp-", "temp_", "temp-", "dump_", "dump-")):
        return True
    return any(d in _TRASH_DIRS for d in parts[:-1])


def audit_new_untracked(before: set[str], after: set[str]) -> tuple[list[str], list[str]]:
    """Return `(new_files, suspect_trash)` comparing untracked sets before and after a turn."""
    new_files = sorted(after - before)
    suspect_trash = [p for p in new_files if is_suspect_trash(p)]
    return new_files, suspect_trash


def snapshot_tree(workdir: Path, ignored: Sequence[str] = ()) -> str | None:
    """Return a git tree SHA capturing tracked and untracked files as they are now, and the files `ignored` (relative
    to `workdir`), which git would leave out.

    Uses a temporary index file so the user's working tree and `.git/index` are never modified.
    Returns None outside a git repository.
    """
    probe = _git(workdir, "rev-parse", "--is-inside-work-tree", "--git-path", "index")  # one git start, not two
    inside = probe.stdout.splitlines()
    if probe.returncode != 0 or not inside or inside[0].strip() != "true":
        return None
    fd, tmp_index = tempfile.mkstemp(prefix="rat-idx-")
    os.close(fd)
    # Remove empty file so git creates a valid index from scratch.
    Path(tmp_index).unlink(missing_ok=True)
    names_file = f"{tmp_index}.names"
    env = dict(os.environ, GIT_INDEX_FILE=tmp_index)
    try:
        # Start from a copy of the repo's own index: its stat cache lets `add -A` skip unchanged files. An index
        # rebuilt from HEAD has none, so every tracked file was read and hashed again, three times a turn.
        real_index = inside[1].strip() if len(inside) > 1 else ""  # relative to workdir
        try:
            if not real_index:
                raise OSError("no index path")
            shutil.copy2(workdir / real_index, tmp_index)  # keep its mtime: git re-checks racily clean entries by it
        except OSError:
            if _git(workdir, "rev-parse", "--verify", "HEAD").returncode == 0:
                _run_git(workdir, "read-tree", "HEAD", env=env)
        add_proc = _run_git(workdir, "add", "-A", env=env)
        if add_proc.returncode != 0:
            return None
        if ignored:  # through a file: there may be more names than a command line holds
            Path(names_file).write_bytes("\0".join(ignored).encode("utf-8", "surrogateescape"))
            if _run_git(workdir, "--literal-pathspecs", "add", "-f", f"--pathspec-from-file={names_file}",
                        "--pathspec-file-nul", env=env).returncode != 0:
                return None
        tree_proc = _run_git(workdir, "write-tree", env=env)
        if tree_proc.returncode != 0:
            return None
        return tree_proc.stdout.strip() or None
    finally:
        Path(tmp_index).unlink(missing_ok=True)
        Path(names_file).unlink(missing_ok=True)


# A diff RAT stores must re-apply with `git apply` whatever the user's git config says: diff.noprefix,
# diff.external, diff.relative, mnemonicPrefix or color.diff=always each produced diffs /undo couldn't reverse
# and the change ledger couldn't read. core.quotePath=false keeps names like "ghi_chú.md" readable: quoted as
# "b/ghi_ch\303\272.md" they were left out of the ledger, /open and the patch view.
_DIFF_ARGS = ("-c", "core.quotePath=false", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative",
              "--src-prefix=a/", "--dst-prefix=b/", "-M")

# What running Python or opening a folder in Finder leaves behind: in a repository without a .gitignore it was listed as
# the agent's change, ahead of the file the agent did change
_NOT_WORK = (":(top)", ":(top,exclude,glob)**/__pycache__/**", ":(top,exclude,glob)**/*.pyc", ":(top,exclude,glob)**/.DS_Store")


def diff_between(workdir: Path, before: str, after: str) -> str:
    """Unified diff of what changed between two snapshots (excludes changes that predate `before`).

    Binary files appear as one `Binary files ... differ` line, not base85 blobs, so the diff stays small.
    Output is capped at MAX_DIFF_BYTES so huge archives cannot exhaust memory or bloat raw run logs.
    """
    return _git(workdir, *_DIFF_ARGS, before, after, "--", *_NOT_WORK, max_bytes=MAX_DIFF_BYTES).stdout


def _drop_binary_stanzas(patch: str) -> str:
    """Remove per-file sections that only say `Binary files ... differ`; git can't reverse-apply them."""
    parts = re.split(r"(?m)^(?=diff --git )", patch)
    return "".join(p for p in parts if not re.search(r"(?m)^Binary files .* differ$", p))


_ZERO_SHA = re.compile(r"^0+$")


def _binary_changes(patch: str) -> list[tuple[str, str, str, str]] | None:
    """(old path, new path, blob before, blob after) for each `Binary files ... differ` section; None if one can't be read."""
    out: list[tuple[str, str, str, str]] = []
    for part in re.split(r"(?m)^(?=diff --git )", patch):
        if not re.search(r"(?m)^Binary files .* differ$", part):
            continue
        head = part.splitlines()[0][len("diff --git "):]
        idx = re.search(r"(?m)^index ([0-9a-f]+)\.\.([0-9a-f]+)", part)
        ren_from = re.search(r"(?m)^rename from (.+)$", part)
        ren_to = re.search(r"(?m)^rename to (.+)$", part)
        if ren_from and ren_to:
            old, new = ren_from.group(1), ren_to.group(1)
        elif (len(head) - 5) % 2 == 0 and head.startswith("a/"):
            n = (len(head) - 5) // 2
            old = new = head[2:2 + n]
            if head[2 + n:] != f" b/{old}":
                return None
        else:
            return None
        if idx is None or '"' in old or '"' in new:
            return None
        out.append((old, new, idx.group(1), idx.group(2)))
    return out


def _undo_binaries(workdir: Path, changes: list[tuple[str, str, str, str]], apply: bool) -> tuple[bool, str]:
    """Put binary files back from the before-blobs the turn's snapshot stored, if they still hold the turn's version."""
    top = repo_toplevel(workdir) or workdir
    for old, new, before, after in changes:
        fp = top / new
        if _ZERO_SHA.match(after):
            if fp.exists():
                return False, f"{new}: changed since the turn"
        else:
            cur = _git(top, "hash-object", "--", new) if fp.is_file() else None
            if cur is None or cur.returncode != 0 or not cur.stdout.strip().startswith(after):
                return False, f"{new}: changed since the turn"
        if not _ZERO_SHA.match(before) and _git(top, "cat-file", "-e", f"{before}^{{blob}}").returncode != 0:
            return False, f"{old}: its earlier version is no longer stored"
    if not apply:
        return True, ""
    for old, new, before, _after in changes:
        if not _ZERO_SHA.match(before):
            blob = _git(top, "cat-file", "blob", before)
            if blob.returncode != 0:
                return False, f"{old}: {blob.stderr.strip()}"
            (top / old).parent.mkdir(parents=True, exist_ok=True)
            (top / old).write_bytes(blob.stdout.encode("utf-8", "surrogateescape"))
        if new != old or _ZERO_SHA.match(before):
            (top / new).unlink(missing_ok=True)
    return True, ""


def apply_binaries(workdir: Path, changes: list[tuple[str, str, str, str]], apply: bool) -> tuple[bool, str]:
    """Carry binary files forward from the after-blobs a snapshot stored (a worktree shares the repo's objects).

    Each file must still be what the diff started from, so a change made here since is never overwritten."""
    top = repo_toplevel(workdir) or workdir
    for old, new, before, after in changes:
        fp = top / old
        if _ZERO_SHA.match(before):
            if (top / new).exists():
                return False, f"{new}: already exists here"
        else:
            cur = _git(top, "hash-object", "--", old) if fp.is_file() else None
            if cur is None or cur.returncode != 0 or not cur.stdout.strip().startswith(before):
                return False, f"{old}: changed here since the diff was made"
        if not _ZERO_SHA.match(after) and _git(top, "cat-file", "-e", f"{after}^{{blob}}").returncode != 0:
            return False, f"{new}: its new version is not stored"
    if not apply:
        return True, ""
    for old, new, _before, after in changes:
        if not _ZERO_SHA.match(after):
            blob = _git(top, "cat-file", "blob", after)
            if blob.returncode != 0:
                return False, f"{new}: {blob.stderr.strip()}"
            (top / new).parent.mkdir(parents=True, exist_ok=True)
            (top / new).write_bytes(blob.stdout.encode("utf-8", "surrogateescape"))
        if new != old or _ZERO_SHA.match(after):
            (top / old).unlink(missing_ok=True)
    return True, ""


def undo_patch(workdir: Path, patch: str, apply: bool = False) -> tuple[bool, str]:
    """Reverse-apply `patch`. With apply=False only checks. Returns (ok, git message).

    Handles modified, created, deleted, and renamed files. Binary files (diffed as `Binary files ... differ`, which
    git can't reverse) are put back from the blobs the turn's snapshot stored.
    Fails (ok=False) when the files changed since the patch was made, so unrelated edits are never discarded.
    """
    binaries = _binary_changes(patch)
    if binaries is None:
        return False, "a binary file in this diff can't be reverted"
    patch = _drop_binary_stanzas(patch)
    if not patch.strip() and not binaries:
        return False, "nothing to undo"
    ok, msg = _undo_binaries(workdir, binaries, apply=False)
    if not ok:
        return False, msg
    args = ["apply", "-R"]
    if patch.strip():
        check = _git(workdir, *args, "--check", "-", stdin=patch)
        if check.returncode != 0:
            return False, check.stderr.strip() or "patch no longer applies cleanly"
    if not apply:
        return True, ""
    if patch.strip():
        done = _git(workdir, *args, "-", stdin=patch)
        if done.returncode != 0:
            return False, done.stderr.strip()
    return _undo_binaries(workdir, binaries, apply=True)


_TASK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")


def store_diff(raw_dir: Path, diff: str) -> Path:
    """Store `diff` once under `raw_dir/diff-<sha12>.patch` using atomic write."""
    import hashlib

    raw_bytes = diff.encode("utf-8", "surrogatepass")
    digest = hashlib.sha1(raw_bytes).hexdigest()[:12]
    target = raw_dir / f"diff-{digest}.patch"
    if target.is_file():
        return target
    raw_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".diff-", suffix=".tmp", dir=str(raw_dir))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(raw_bytes)
        os.replace(tmp_name, target)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return target


def read_diff(record: dict, raw_dir: Path) -> str | None:
    """Read diff from `record`, resolving `diff_file` inside `raw_dir` if present. None if missing."""
    diff_file = record.get("diff_file")
    if isinstance(diff_file, str) and diff_file.strip():
        base = raw_dir.resolve()
        target = (base / diff_file.strip()).resolve()
        if target.parent != base or not target.is_file():
            return None
        try:
            return target.read_text(encoding="utf-8", errors="surrogateescape")
        except OSError:
            return None
    diff = record.get("diff")
    return diff if isinstance(diff, str) else ""


def _stored_diff(fp: Path) -> str | None:
    import json

    try:
        d = json.loads(fp.read_text(encoding="utf-8", errors="surrogateescape"))
    except (OSError, ValueError):
        return None
    if not isinstance(d, dict):
        return None
    diff = read_diff(d, fp.parent)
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
