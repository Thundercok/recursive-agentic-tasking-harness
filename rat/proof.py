"""Does a test fail without the change? The project check, run on the starting code with only the changed tests."""
from __future__ import annotations

import threading
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from fnmatch import fnmatchcase
from pathlib import Path, PurePosixPath

from rat import envfile, leaf_space
from rat.leaf_space import LeafSpace
from rat.log import warn
from rat.verifier import CheckResult, run_check
from rat.worktree import _DIFF_ARGS, _git, repo_toplevel, snapshot_tree

_TEST_FOLDERS = {"tests", "test", "__tests__"}
_TEST_NAMES = ("conftest.py", "test_*.py", "*_test.py", "*_test.go", "*.test.*", "*.spec.*")
_CONFIGS = ("pyproject.toml", "pytest.ini", ".pytest.ini", "tox.ini", "setup.cfg", "Cargo.toml", "go.mod", "go.work",
            "tsconfig.json", "vitest.config.*", "vite.config.*", "jest.config.*")


class _CannotTell(Exception):
    """Whatever keeps the proof from an answer; its text says what."""


def is_test_file(path: str) -> bool:
    *folders, name = path.split("/")
    return not _TEST_FOLDERS.isdisjoint(folders) or any(fnmatchcase(name, pattern) for pattern in _TEST_NAMES)


def _changed(workdir: Path, start: str, now: str) -> list[str]:
    """Files that differ between two snapshots, relative to the repo root. A rename is two: one gone, one new."""
    top = repo_toplevel(workdir)
    shown = _git(workdir, "rev-parse", "--show-prefix")
    if top is None or shown.returncode != 0:
        raise _CannotTell("not a git repository")
    out = _git(top, *_DIFF_ARGS, "--no-renames", "--name-only", "-z", start, now)
    if out.returncode != 0:
        raise _CannotTell(out.stderr.strip())
    prefix = shown.stdout.rstrip("\n")
    linked = leaf_space.linked_names(workdir, start)  # the old code gets the user's

    def counts(name: str) -> bool:
        parts = name.split("/")
        in_linked = "/".join(parts[:prefix.count("/") + 1]) in linked
        return not in_linked and "__pycache__" not in parts and not name.endswith(".pyc")

    return [name for name in out.stdout.split("\0") if name and counts(name)]


def changed_since(workdir: Path, start_tree: str) -> list[str]:
    """Files changed since the snapshot `start_tree`, relative to the repo root; empty when git cannot say."""
    try:
        now = snapshot_tree(workdir)
        return _changed(workdir, start_tree, now) if now else []
    except (_CannotTell, OSError):
        return []


def _maybe_from_the_users_folder(workdir: Path, start: str, changed: list[str]) -> str:
    """An added file that the old code, which does not have it, may have found in the user's folder; or ""."""
    # The worktree of the old code is inside the user's folder, so tools that look for a config or a node package in the
    # folders above get there; and an editable install names that folder, so a missing top-level module is found in it.
    listed = _git(workdir, "ls-tree", "-r", "-z", "--name-only", "--full-tree", start)
    if listed.returncode != 0:
        raise _CannotTell(listed.stderr.strip())
    at_start = set(listed.stdout.split("\0"))
    prefix = _git(workdir, "rev-parse", "--show-prefix").stdout.rstrip("\n")
    for name in changed:
        if name in at_start:
            continue
        new_module = name.endswith(".py") and not is_test_file(name) and \
            not any((parent / "__init__.py").as_posix() in at_start for parent in PurePosixPath(name).parents)
        folder, base = name[:name.rfind("/") + 1], name.split("/")[-1]
        config = folder in ("", prefix) and any(fnmatchcase(base, pattern) for pattern in _CONFIGS)
        if new_module or config or base == "package.json":
            return name
    return ""


@contextmanager
def _space(workdir: Path, name: str, tree: str) -> Iterator[LeafSpace]:
    space = leaf_space.open_space(workdir, name, tree)
    if space is None:
        raise _CannotTell("no commit to make a worktree from")
    try:
        yield space
    finally:
        try:
            leaf_space.close(space)
        except (OSError, RuntimeError):
            warn("proof: the worktree %s could not be removed", space.wt.path)


def _run_in(space: LeafSpace, workdir: Path, cmd: str, timeout: float,
            cancel_event: threading.Event | None) -> CheckResult:
    """The check `cmd` run in `space`; _CannotTell when it did not run to its end."""
    with envfile.use_space(workdir, space.path):
        res = run_check(envfile.command_in_space(cmd, workdir, space.path), space.path, timeout=timeout,
                        cancel_event=cancel_event)
    if res.timed_out or (cancel_event is not None and cancel_event.is_set()):  # its exit code says nothing
        raise _CannotTell("the check timed out" if res.timed_out else "cancelled")
    if res.exit_code < 0 or res.exit_code in (137, 143):  # the shell's codes for SIGKILL and SIGTERM
        raise _CannotTell(f"the check was killed (exit {res.exit_code})")
    return res


def check_old_code(workdir: Path, start_tree: str, cmd: str, timeout: float, *,
                   cancel_event: threading.Event | None = None) -> CheckResult | None:
    """The result of the check `cmd` on a clean copy of the snapshot `start_tree`, or None when it cannot tell.
    A failure there may be the copy's own: something git does not hold."""
    try:
        now = None if leaf_space.is_ignored(workdir) else snapshot_tree(workdir)
        if now is None:
            raise _CannotTell("git does not see this folder")
        if added := _maybe_from_the_users_folder(workdir, start_tree, _changed(workdir, start_tree, now)):
            raise _CannotTell(f"the old code may have used the new {added}")
        with _space(workdir, f"before-{uuid.uuid4().hex[:8]}", start_tree) as old:
            return replace(_run_in(old, workdir, cmd, timeout, cancel_event), cmd=cmd)
    except Exception as exc:  # noqa: BLE001 - only an extra question about a check that failed already
        warn("proof: could not run the check on the old code: %s", exc)
        return None


def prove_change(workdir: Path, start_tree: str, cmd: str, timeout: float, *,
                 cancel_event: threading.Event | None = None, name: str = "") -> str:
    """What the check `cmd`, which passes in `workdir`, says about the change since the snapshot `start_tree`:

    proven      it fails on the old code with the changed tests, and passes on a clean copy of the new code
    not_proven  it passes on the old code too
    tests_only  only test files changed
    no_change   nothing changed
    unknown     cannot tell: a time-out, a cancel, a killed check, an error, a clean copy where the check fails too,
                or old code that passes but may have used a file the change added
    Known limit: a tool that takes its config from the user's folder may write its cache or lock file there.

    `name` starts the names of its worktrees."""
    name = name or f"proof-{uuid.uuid4().hex[:8]}"

    def passes(space: LeafSpace) -> bool:
        return _run_in(space, workdir, cmd, timeout, cancel_event).passed

    try:
        if leaf_space.is_ignored(workdir):  # git shows no change there, whatever changed
            raise _CannotTell("git ignores this folder")
        now = snapshot_tree(workdir)
        if now is None:
            raise _CannotTell("could not snapshot the folder")
        changed = _changed(workdir, start_tree, now)
        if not changed:
            return "no_change"
        tests = [f for f in changed if is_test_file(f)]
        if len(tests) == len(changed):
            return "tests_only"
        with _space(workdir, f"{name}-old", start_tree) as old:
            # as if the tests had been changed in there: put back, they are what they are now, or gone
            leaf_space.put_back(replace(old, workdir=old.wt.repo_root, base_tree=now), tests)
            if passes(old):
                if added := _maybe_from_the_users_folder(workdir, start_tree, changed):
                    raise _CannotTell(f"the old code may have used the new {added}")
                return "not_proven"
        # The old code may fail for a reason of its own: something git does not hold, so no clean copy has it.
        with _space(workdir, f"{name}-new", now) as new:
            return "proven" if passes(new) else "unknown"
    except Exception as exc:  # noqa: BLE001 - the check has passed already; no trouble here may fail the work
        warn("proof: could not tell whether a test fails without the change: %s", exc)
        return "unknown"
