"""One git worktree per step of a task tree: made from the folder as it is now, merged back as one patch."""
from __future__ import annotations

import os
import posixpath
import shutil
import tempfile
import threading
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from rat.worktree import (
    _DIFF_ARGS, TaskWorktree, _git, _run_git, cleanup_worktree, create_worktree, has_commit, repo_toplevel,
    snapshot_tree,
)

LINKED = ("node_modules", ".venv", "venv", ".env")  # symlinked into a space so checks run there; a link is not merged
WORKTREES = ".rat_worktrees"  # where create_worktree puts them

# Steps run in parallel. Adding and pruning worktrees write the repo's shared files, two patches applied at once could
# each pass git's check and then collide, and a step must not start from a half-merged folder.
_LOCK = threading.Lock()


@dataclass
class LeafSpace:
    workdir: Path
    path: Path  # the step's equivalent of workdir
    base_tree: str
    wt: TaskWorktree
    linked: list[str] = field(default_factory=list)  # what open_space linked, relative to the repo root: never merged
    targets: set[str] = field(default_factory=set)  # where those links lead: a step may move or copy them
    files: list[str] = field(default_factory=list)  # the step's own, relative to the repo root: merged even if ignored
    ignored: list[str] = field(default_factory=list)  # ignored files the space started with
    by_checks: set[str] = field(default_factory=set)  # ignored files that a check wrote, not the step


def _prefix(workdir: Path) -> str:
    """`workdir` relative to the repo root: "" or "sub/dir/". Asked of git, since either path may hold symlinks."""
    return _git(workdir, "rev-parse", "--show-prefix").stdout.rstrip("\n")


def is_ignored(folder: Path) -> bool:
    """Whether the repo that holds `folder` ignores all of it: git then says nothing about what happens in there."""
    return _git(folder, "check-ignore", "-q", ".").returncode == 0


def linked_names(workdir: Path, tree: str) -> list[str]:
    """The LINKED names that a space made from `tree` gets as links to the user's: what `tree` holds is a file there
    like any other. Relative to the repo root."""
    prefix = _prefix(workdir)
    names = [prefix + name for name in LINKED if (workdir / name).exists()]
    listed = _git(workdir, "--literal-pathspecs", "ls-tree", "-z", "--name-only", "--full-tree", tree, "--", *names)
    if listed.returncode != 0:
        raise RuntimeError(f"Could not read the step's start: {listed.stderr.strip()}")
    held = set(listed.stdout.split("\0"))
    return [name for name in names if name not in held]


def is_key_file(name: str) -> bool:
    """`.env`, or one like `.env.local`."""
    return f"{posixpath.basename(name)}.".startswith(".env.")


def any_ignored(workdir: Path, files: Sequence[str]) -> bool:
    """Whether git ignores one of `files`, relative to workdir."""
    return bool(files) and _git(workdir, "check-ignore", "-q", "-z", "--stdin", stdin="\0".join(files)).returncode == 0


def _ignored_in(top: Path, files: Sequence[str]) -> list[str]:
    """The files that git ignores because it ignores one of `files`, or a folder it is in. Never one that is or could
    be linked, or a key file: the user's keys must not get into git's object store."""
    found = []
    for name in files:
        if _git(top, "check-ignore", "-q", "--no-index", "--", name).returncode != 0:  # the space's index holds some
            continue
        listed = _git(top, "ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--", f":(literal){name}")
        if listed.returncode != 0:
            raise RuntimeError(f"Could not list what git ignores: {listed.stderr.strip()}")
        found += [n for n in listed.stdout.split("\0")
                  if n and not n.endswith("/") and set(LINKED).isdisjoint(n.split("/"))
                  and not any(map(is_key_file, n.split("/")))]
    return list(dict.fromkeys(found))


def _submodules(top: Path, tree: str = "") -> list[str]:
    """Folders that git's index, or `tree`, holds as a commit of another repo, relative to `top`."""
    listed = _git(top, *(("ls-tree", "-r", "-z", "--full-tree", tree) if tree else ("ls-files", "-s", "-z")))
    if listed.returncode != 0:
        raise RuntimeError(f"Could not list the submodules: {listed.stderr.strip()}")
    return [entry.split("\t", 1)[1] for entry in listed.stdout.split("\0") if entry.startswith("160000 ")]


def in_other_repo(workdir: Path, files: list[str]) -> bool:
    """Whether one of `files` (relative to workdir) is, or lies in, a submodule or a git repository of its own."""
    if (top := repo_toplevel(workdir)) is None:
        return False
    prefix, inner = _prefix(workdir), {name.casefold() for name in _submodules(top)}  # macOS ignores case
    for name in files:
        path = PurePosixPath(name)
        for folder in (path, *path.parents):
            if folder.parts and (os.path.lexists(workdir / folder / ".git") or
                                 posixpath.normpath(prefix + str(folder)).casefold() in inner):
                return True
    return False


def _in_place(wt: Path, name: str) -> bool:
    """Whether the folder of `name` is really there in the worktree, not behind a link that may lead to the user's."""
    folder = posixpath.dirname(name)
    return os.path.isdir(wt / folder) and Path(os.path.realpath(wt / folder)) == Path(os.path.realpath(wt)) / folder


def _link(s: LeafSpace, dest: Path, source: Path) -> None:
    dest.symlink_to(source, target_is_directory=source.is_dir())
    s.targets.add(str(source))


def _link_node_modules(s: LeafSpace, name: str) -> list[Path]:
    """Make `name` in the space a link to the user's node_modules. In a node workspace that holds links to the
    project's own packages: then it becomes a folder with those links leading to the space's packages, and the other
    entries to the user's. Returns where the links into the project lead, relative to the repo root.
    A package that loads ignored build output (dist/) fails until the step builds it: the user's may be stale.
    A linked package that git ignores as a whole is not in the space: it stays the user's."""
    source, dest, wt = s.wt.repo_root / name, s.wt.path / name, s.wt.path
    real_top = Path(os.path.realpath(s.wt.repo_root))
    targets: dict[Path, Path] = {}  # each entry, and where its link leads
    own = []
    for entry in [*source.glob("*"), *source.glob("@*/*"), *source.glob(".bin/*")]:
        if entry.parent == source and entry.is_dir() and (entry.name == ".bin" or entry.name.startswith("@")):
            continue  # its entries come one by one
        target, targets[entry] = Path(os.path.realpath(entry)), entry
        if not target.is_relative_to(real_top):
            continue
        inside = target.relative_to(real_top)
        # Git may ignore the target. In a package the space has, it is build output, which the step will make there.
        packaged = any((wt / folder / "package.json").is_file() for folder in inside.parents if folder.parts)
        if "node_modules" not in inside.parts and (packaged or (wt / inside).exists()):
            targets[entry] = wt / inside
            own.append(inside)
    if not own:  # one link for the whole folder
        targets, dest, source = {source: source}, dest.parent, source.parent
    for entry, target in targets.items():
        link = dest / entry.relative_to(source)
        link.parent.mkdir(parents=True, exist_ok=True)
        _link(s, link, target)
    return own


def open_space(workdir: Path, name: str, tree: str | None = None, files: Sequence[str] = (),
               finished: Sequence[str] = ()) -> LeafSpace | None:
    """A new worktree holding `tree` (default: the folder now, uncommitted work included, and what git ignores of the
    step's `files` and of `finished`, those of the steps before it, which are not this step's to change).

    None outside a git repository, before its first commit, or in a folder that the repository ignores."""
    top = repo_toplevel(workdir)
    if top is None or not has_commit(top) or is_ignored(workdir):
        return None
    prefix = _prefix(workdir)
    own = [posixpath.normpath(prefix + name) for name in files]
    before = [posixpath.normpath(prefix + name) for name in finished]
    ignored = _ignored_in(top, list(dict.fromkeys(own + before))) if tree is None else []
    with _LOCK:
        tree = tree or snapshot_tree(top, ignored)
    if tree is None:
        raise RuntimeError("Could not snapshot the folder for this step.")
    made = _run_git(top, "-c", "user.name=rat", "-c", "user.email=rat@localhost",
                    "commit-tree", tree, "-p", "HEAD", "-m", "rat: start of a step")
    if made.returncode != 0:
        raise RuntimeError(f"Could not create a worktree for this step: {made.stderr.strip()}")
    with _LOCK:
        wt = create_worktree(top, name, base_ref=made.stdout.strip())
    space = LeafSpace(workdir=workdir, path=wt.path / prefix, base_tree=tree, wt=wt, files=own, ignored=ignored)
    try:
        space.path.mkdir(parents=True, exist_ok=True)  # git has no empty folders
        for linked in linked_names(workdir, tree):
            base, dest = posixpath.basename(linked), wt.path / linked
            if base != "node_modules" and not os.path.lexists(dest):
                _link(space, dest, workdir.absolute() / base)
                space.linked.append(linked)
        packages = [Path(prefix)]
        for package in packages:  # grows: a workspace package has a node_modules too, which may lead to more packages
            name = (package / "node_modules").as_posix()
            if (top / name).is_dir() and _in_place(wt.path, name) and not os.path.lexists(wt.path / name):
                space.linked.append(name)
                packages += _link_node_modules(space, name)
    except OSError:
        close(space)
        raise
    return space


def add_files(s: LeafSpace, files: list[str]) -> bool:
    """The step may now change these too (relative to workdir). False when git ignores one that the user has: the space
    did not start with it, so the step needs a new one."""
    prefix = _prefix(s.workdir)
    new = [name for f in files if (name := posixpath.normpath(prefix + f)) not in s.files]
    s.files += new
    return set(_ignored_in(s.wt.repo_root, new)) <= set(s.ignored)


def stashed(workdir: Path) -> list[tuple[str, str]] | None:
    """The entries of the repo's stash, newest first: commit and message. All its worktrees share one stash.
    None when git could not say."""
    listed = _git(workdir, "stash", "list", "-z", "--format=%H%x00%gs")
    if listed.returncode != 0:
        return None
    fields = listed.stdout.split("\0")
    return list(zip(fields[::2], fields[1::2]))


def restore_stash(workdir: Path, before: list[tuple[str, str]]) -> list[str]:
    """Put back the entries of `before` that are gone; returns their messages. Never drops one."""
    if not before:
        return []
    with _LOCK:
        if (entries := stashed(workdir)) is None:
            raise RuntimeError("Could not read the git stash.")
        now = {commit for commit, _ in entries}
        lost = [(commit, message) for commit, message in reversed(before) if commit not in now]
        for commit, message in lost:
            done = _run_git(workdir, "-c", "user.name=rat", "-c", "user.email=rat@localhost",
                            "stash", "store", "-m", message, commit)
            if done.returncode != 0:
                raise RuntimeError(f"Could not put back the stash entry {commit}: {done.stderr.strip()}")
    return [message for _, message in lost]


def _after(s: LeafSpace) -> str:
    """The space's files as they are now, as a tree: the agent may have committed, so HEAD says nothing."""
    # all of it; s.path may be gone, if the step moved it
    tree = snapshot_tree(s.wt.path, _ignored_in(s.wt.path, s.files))
    if tree is None:
        raise RuntimeError("Could not snapshot the step's worktree.")
    return tree


def _carried(s: LeafSpace, after: str) -> tuple[list[str], list[str]]:
    """Links RAT made, or others into the user's node_modules, that the step moved or copied to a new place; and which
    of those now stand where the start had a file or a folder."""
    raw = _git(s.wt.repo_root, *_DIFF_ARGS, "--no-renames", "--raw", "-z", s.base_tree, after)
    if raw.returncode != 0:
        raise RuntimeError(f"Could not diff the step's worktree: {raw.stderr.strip()}")
    fields = raw.stdout.split("\0")
    entries = [(name, *entry.split(" ")[:2]) for entry, name in zip(fields[::2], fields[1::2])]
    found = []
    for name in (name for name, _, mode in entries if mode == "120000"):
        try:
            target = os.readlink(s.wt.path / name)
        except OSError:
            continue
        rest = os.path.relpath(target, s.wt.repo_root) if os.path.isabs(target) else ""
        if target in s.targets or (not rest.startswith("../") and "node_modules" in rest.split("/")):
            found.append(name)
    had = {name for name, old_mode, _ in entries if old_mode != ":000000"}
    had |= {parent.as_posix() for name in had for parent in PurePosixPath(name).parents}
    return found, [name for name in found if name in had]


def replaced_by_links(s: LeafSpace) -> list[str]:
    """Files or folders the step replaced by a link that is not merged, relative to the repo root: that they are gone
    is not merged either."""
    return _carried(s, _after(s))[1]


def _is_cache(name: str) -> bool:
    return name.casefold().endswith((".pyc", ".tsbuildinfo")) or any(
        part.strip("_").endswith("cache") or part in (".coverage", ".ds_store", ".hypothesis", ".tox", ".nox")
        for part in name.casefold().split("/"))


def not_taken(s: LeafSpace) -> list[str]:
    """New files of the step that merging leaves behind, relative to workdir: git ignores them, or they are in a git
    repository of their own (that folder is named, with a "/"). Without caches and what tools install, like .venv."""
    top = s.wt.path
    listed = _git(top, "ls-files", "--others", "--ignored", "--exclude-standard", "-z")
    if listed.returncode != 0:
        raise RuntimeError(f"Could not list what git ignores: {listed.stderr.strip()}")
    found = set(listed.stdout.split("\0")) - {""} - set(_ignored_in(top, s.files))
    found |= {f"{name}/" for name in _submodules(top, _after(s))
              if (top / name).is_dir() and any((top / name).iterdir())}
    links = {name for name in s.linked if (top / name).is_symlink()}  # one the step replaced by a file is its work
    installed = {name for name in LINKED if name != ".env"}
    prefix = _prefix(s.workdir)
    names = {posixpath.relpath(name, prefix or ".") + "/" * name.endswith("/") for name in found - links
             if installed.isdisjoint(name.split("/")) and not _is_cache(name)}
    return sorted(names - s.by_checks)


def _diff(s: LeafSpace, after: str, *options: str) -> bytes:
    """`git diff` from the space's start to the tree `after`, without the links RAT made."""
    excluded = [f":(exclude,literal){name}" for name in {*s.linked, *_carried(s, after)[0]}]
    proc = _git(s.wt.repo_root, *_DIFF_ARGS, "--no-renames", *options, s.base_tree, after, "--", ".", *excluded)
    if proc.returncode != 0:
        raise RuntimeError(f"Could not diff the step's worktree: {proc.stderr.strip()}")
    return proc.stdout.encode("utf-8", "surrogateescape")  # _git decodes this way, so these are git's own bytes


def _names(s: LeafSpace, after: str) -> list[str]:
    """Changed files, relative to the repo root."""
    out = _diff(s, after, "--name-only", "-z").decode("utf-8", "surrogateescape")
    return [name for name in out.split("\0") if name]


def changed_files(s: LeafSpace) -> list[str]:
    """Files the step changed, relative to workdir; one outside it starts with `../`."""
    prefix = _prefix(s.workdir)
    return [posixpath.relpath(name, prefix or ".") for name in _names(s, _after(s))]


def put_back(s: LeafSpace, files: list[str]) -> None:
    """Undo the step's changes to `files` (named as `changed_files` does)."""
    if not files:
        return
    prefix, top = _prefix(s.workdir), s.wt.path
    names = [posixpath.normpath(posixpath.join(prefix, name)) for name in files]  # relative to the repo root
    listed = _git(top, "ls-tree", "-r", "-z", "--name-only", "--full-tree", s.base_tree)
    if listed.returncode != 0:
        raise RuntimeError(f"Could not read the step's start: {listed.stderr.strip()}")
    at_start = set(listed.stdout.split("\0"))
    # Delete before anything is restored: a restored link may stand where a folder is now, and lead to the user's files.
    real_top = os.path.realpath(top)
    for name in names:
        if name in at_start or not os.path.lexists(top / name):
            continue
        expected = os.path.normpath(os.path.join(real_top, posixpath.dirname(name)))
        if name.startswith("../") or os.path.realpath((top / name).parent) != expected:
            raise RuntimeError(f"will not delete {name}: it leads outside the step's worktree")
        if (top / name).is_dir() and not (top / name).is_symlink():  # a git repository of its own
            shutil.rmtree(top / name)
        else:
            (top / name).unlink()
    if back := [name for name in names if name in at_start]:
        done = _git(top, "--literal-pathspecs", "checkout", s.base_tree, "--pathspec-from-file=-",
                    "--pathspec-file-nul", stdin="\0".join(back))
        if done.returncode != 0:
            raise RuntimeError(f"Could not undo changes in the step's worktree: {done.stderr.strip()}")


def _patch(s: LeafSpace, after: str) -> bytes:
    return _diff(s, after, "--binary", "-U3", "--submodule=short")


def patch(s: LeafSpace) -> bytes:
    """The step's changes, whole and binary-safe. Settings that would make it fail to apply are overridden."""
    return _patch(s, _after(s))


Saved = dict[Path, "tuple[str, bytes, int] | None"]


def _read(fp: Path) -> tuple[str, bytes, int] | None:
    if fp.is_symlink():
        return "link", os.fsencode(os.readlink(fp)), 0
    if fp.is_file():
        return "file", fp.read_bytes(), fp.stat().st_mode & 0o7777
    return None


def _missing_folders(top: Path, files: Saved) -> list[Path]:
    """Folders an apply would have to make for these files, deepest first."""
    found = {parent for fp in files for parent in fp.parents if top in parent.parents and not parent.is_dir()}
    return sorted(found, key=lambda p: len(p.parts), reverse=True)


def _put(fp: Path, old: tuple[str, bytes, int]) -> None:
    """Write beside `fp`, then rename over it: whatever fails, the path never ends up missing or half written."""
    kind, data, mode = old
    with tempfile.TemporaryDirectory(prefix=".rat-restore-", dir=fp.parent) as scratch:
        tmp = Path(scratch) / "file"
        if kind == "link":
            tmp.symlink_to(os.fsdecode(data))
        else:
            tmp.write_bytes(data)
            tmp.chmod(mode)
        os.replace(tmp, fp)


def _keep_copy(top: Path, name: str, data: bytes) -> str:
    """Save what could not be put back, so the user's bytes are not lost with this process."""
    for folder in (top / WORKTREES, None):  # None: the system's temp folder
        try:
            fd, path = tempfile.mkstemp(prefix="saved-", suffix=f"-{name[-80:]}", dir=folder)
            with os.fdopen(fd, "wb") as out:
                out.write(data)
            return path
        except OSError:
            pass
    return "none, no copy could be written"


def _restore(top: Path, saved: Saved, new_folders: list[Path]) -> list[str]:
    """Put back the files a half-done apply touched. Returns those it could not."""
    failed = []
    for fp, old in saved.items():
        try:
            if old is None and (fp.is_symlink() or fp.is_file()):
                fp.unlink()
        except OSError:
            failed.append(str(fp))
    # Before the old files return: one of these folders may sit where a file was.
    for folder in new_folders:
        try:
            folder.rmdir()
        except OSError:
            pass  # never made, or holds something that is not ours
    for fp, old in saved.items():
        if old is None:
            continue
        try:
            if _read(fp) != old:
                fp.parent.mkdir(parents=True, exist_ok=True)
                _put(fp, old)
        except OSError:
            failed.append(f"{fp} (its earlier content: {_keep_copy(top, fp.name, old[1])})")
    return failed


def _keep_modes(saved: Saved) -> None:
    """git writes a changed file as 644 or 755. Give it back the user's permissions, with git's say on executing."""
    for fp, old in saved.items():
        if old is None or old[0] != "file" or fp.is_symlink() or not fp.is_file():
            continue
        mode = old[2] & ~0o111
        if fp.stat().st_mode & 0o100:
            mode |= (old[2] & 0o111) or (old[2] & 0o444) >> 2  # newly executable: for those who may read it
        try:
            fp.chmod(mode)
        except OSError:
            pass  # the content is merged; a mode that can't be set is no reason to report failure


def merge(s: LeafSpace) -> tuple[bool, str]:
    """Apply the step's changes to the folder's files only, all of them or none. (False, git's reason) if not."""
    try:
        after = _after(s)  # one tree for the patch and for the list of files to put back
        data = _patch(s, after).decode("utf-8", "surrogateescape")
        if not data:
            return True, ""
        names = _names(s, after)
    except RuntimeError as exc:
        return False, str(exc)
    top = s.wt.repo_root
    args = ("apply", "--whitespace=nowarn", "--no-ignore-whitespace")
    with _LOCK:
        check = _git(top, *args, "--check", "-", stdin=data)
        if check.returncode != 0:
            return False, check.stderr.strip() or "the patch does not apply"
        # The check can't foresee a failing write (permissions, full disk), and git leaves what it already wrote.
        try:
            saved = {top / name: _read(top / name) for name in names}
            new_folders = _missing_folders(top, saved)
        except OSError as exc:
            return False, str(exc)
        try:
            done = _git(top, *args, "-", stdin=data)
        except BaseException as exc:  # an interrupt mid-write must not leave the folder half merged
            for lost in _restore(top, saved, new_folders):
                exc.add_note(f"could not restore: {lost}")
            raise
        if done.returncode == 0:
            _keep_modes(saved)
            return True, ""
        why = done.stderr.strip() or f"git apply exit {done.returncode}"
        failed = _restore(top, saved, new_folders)
    return False, why + (f"\ncould not restore: {', '.join(failed)}" if failed else "")


def _unlink_linked(s: LeafSpace) -> None:
    """Drop the links themselves before the worktree is deleted, so nothing can follow them into the user's folder."""
    prefix = s.path.relative_to(s.wt.path)
    for name in {*s.linked, *((prefix / name).as_posix() for name in LINKED)}:
        link = s.wt.path / name
        if not _in_place(s.wt.path, name):
            continue  # the step put a link where a folder was: what is behind it is not ours
        if link.is_symlink():
            link.unlink()
        elif name in s.linked:
            shutil.rmtree(link, ignore_errors=True)  # a folder of links, which this does not follow


def close(s: LeafSpace) -> None:
    """Delete the step's worktree. What the links point to stays."""
    _unlink_linked(s)
    with _LOCK:
        cleanup_worktree(s.wt)


def remove_leftovers(workdir: Path, prefix: str) -> None:
    """Delete worktrees named `prefix`... that a killed run left behind."""
    top = repo_toplevel(workdir)
    safe = "".join(ch if ch.isalnum() or ch in ("-", "_") else "_" for ch in prefix)  # as create_worktree names them
    if top is None or not safe:  # an empty prefix would delete every RAT worktree
        return
    base, sub = top / WORKTREES, _prefix(workdir)
    # A kill during `git worktree add` leaves it locked: neither one --force nor prune removes that, folder or not.
    listed = _git(top, "worktree", "list", "--porcelain", "-z").stdout.split("\0")
    with _LOCK:
        for path in (Path(line[len("worktree "):]) for line in listed if line.startswith("worktree ")):
            if path.name.startswith(safe) and os.path.realpath(path.parent) == os.path.realpath(base):
                _run_git(top, "worktree", "unlock", str(path))
    for path in sorted(base.iterdir()) if base.is_dir() else []:
        if path.name.startswith(safe) and path.is_dir() and not path.is_symlink():
            close(LeafSpace(workdir=workdir, path=path / sub, base_tree="", wt=TaskWorktree(top, path, "")))
    with _LOCK:
        _run_git(top, "worktree", "prune")  # a folder already gone stays registered and blocks its name
