"""Is what a child read still what is there? Roots are git tree ids, so equal roots are one string compare, and git
diff-tree walks only the subtrees that differ (pointers.md §4.8)."""
from __future__ import annotations

import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from rat.ptr.contract import ChildBrief, ChildReport, current_root, root_sha
from rat.ptr.errors import PtrError
from rat.ptr.objects import ObjectStore
from rat.ptr.pointer import parse_pointer

__all__ = ["Freshness", "StaleReport", "changed_between", "check_brief", "check_report", "current_root"]

Freshness = Literal["fresh", "stale_irrelevant", "stale_relevant"]


@dataclass(frozen=True)
class StaleReport:
    verdict: Freshness
    old_root: str
    new_root: str
    changed_paths: tuple[str, ...]       # repo paths that differ between the roots, relative to the workdir
    relevant: tuple[str, ...]            # changed paths the child read or changed itself
    ref_drift: tuple[tuple[str, str, str], ...] = ()   # (ref name, pinned oid, current oid)

    def line(self) -> str:
        """One line for Node.stale: the verdict and up to 5 paths."""
        paths = self.relevant or self.changed_paths
        more = f" +{len(paths) - 5} more" if len(paths) > 5 else ""
        return self.verdict + (f": {', '.join(paths[:5])}{more}" if paths and self.verdict != "fresh" else "")


def _git(workdir: Path, *args: str) -> str:
    proc = subprocess.run(["git", *args], cwd=workdir, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise PtrError("NOT_A_REPO", f"git {args[0]} failed: {proc.stderr.strip()[:200]}")
    return proc.stdout


def changed_between(workdir: Path, old_root: str, new_root: str) -> list[str]:
    """Paths that differ, relative to workdir (a project in a subfolder names its files from there)."""
    old, new = root_sha(old_root), root_sha(new_root)
    if not old or not new or old == new:
        return []
    out = _git(workdir, "diff-tree", "-r", "-z", "--name-only", "--no-renames", old, new)
    prefix = _git(workdir, "rev-parse", "--show-prefix").strip()
    names = [n for n in out.split("\0") if n]
    return [n[len(prefix):] for n in names if n.startswith(prefix)]


def _verdict(workdir: Path, old: str, new: str, paths: set[str], drift: tuple) -> StaleReport:
    if old == new and not drift:
        return StaleReport("fresh", old, new, (), ())
    changed = tuple(changed_between(workdir, old, new))
    relevant = tuple(p for p in changed if p in paths) + tuple(f"ref:{d[0]}" for d in drift)
    return StaleReport("stale_relevant" if relevant else "stale_irrelevant", old, new, changed, relevant, drift)


def check_brief(store: ObjectStore, brief: ChildBrief, workdir: Path, *, new_root: str | None = None) -> StaleReport:
    """Before a child starts: did its repo inputs change since the brief was made, or did a pinned ref move?"""
    paths: set[str] = set()
    drift = []
    for inp in brief.inputs:
        p = parse_pointer(inp.ptr)
        if p.scheme == "repo":
            paths.add(p.target)
        elif p.scheme == "ref" and p.at:
            now = store.ref_get(p.target)
            if now is not None and now != inp.oid:
                drift.append((p.target, inp.oid, now))
    new = current_root(workdir) if new_root is None else new_root
    return _verdict(Path(workdir), brief.repo_root, new, paths, tuple(drift))


def check_report(store: ObjectStore, report: ChildReport, workdir: Path, *, own_changes: Sequence[str] = (),
                 new_root: str | None = None) -> StaleReport:
    """Before the parent merges or uses a report: did what the child read, or the files it changed, change since
    its base root?"""
    paths = {e.path for e in report.read_set if e.path} | set(own_changes)
    new = current_root(workdir) if new_root is None else new_root
    return _verdict(Path(workdir), report.base_root, new, paths, ())
