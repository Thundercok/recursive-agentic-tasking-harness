"""The processes rat started: the child tree of this process, read from `ps` (macOS and Linux)."""
from __future__ import annotations

import os
import subprocess
from dataclasses import dataclass


@dataclass(frozen=True)
class Proc:
    pid: int
    ppid: int
    elapsed: str  # ps's own [[dd-]hh:]mm:ss
    command: str


def _parse(text: str) -> list[Proc]:
    out: list[Proc] = []
    for ln in text.splitlines():
        parts = ln.split(None, 3)
        if len(parts) < 4 or not (parts[0].isdigit() and parts[1].isdigit()):
            continue
        out.append(Proc(int(parts[0]), int(parts[1]), parts[2], parts[3]))
    return out


def ps_table() -> list[Proc]:
    """Every process on the machine. [] when `ps` is unavailable."""
    try:
        raw = subprocess.run(["ps", "-axo", "pid=,ppid=,etime=,command="], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        return []
    return _parse(raw)


def owned_counts(owners: dict[int, str], table: list[Proc]) -> tuple[dict[str, int], list[int]]:
    """Per chat: its agent process plus everything below it. Also returns the owner pids that are gone."""
    alive = {p.pid for p in table}
    counts: dict[str, int] = {}
    for pid, key in owners.items():
        if pid in alive:
            counts[key] = counts.get(key, 0) + 1 + len(descendants(pid, table))
    return counts, [pid for pid in owners if pid not in alive]


def descendants(root_pid: int | None = None, table: list[Proc] | None = None) -> list[Proc]:
    """Every process below `root_pid` (default: this one), parents before children. [] when `ps` is unavailable."""
    root = os.getpid() if root_pid is None else root_pid
    if table is None:
        table = ps_table()
    kids: dict[int, list[Proc]] = {}
    for p in table:
        kids.setdefault(p.ppid, []).append(p)
    out: list[Proc] = []
    stack = list(reversed(kids.get(root, [])))
    seen = {root}
    while stack:
        p = stack.pop()
        if p.pid in seen:
            continue
        seen.add(p.pid)
        out.append(p)
        stack.extend(reversed(kids.get(p.pid, [])))
    return [p for p in out if not p.command.startswith("ps -axo")]  # not the `ps` that listed them


_PROBE_MARKERS = ("claude -p ok --output-format stream-json", "agy -p /usage")  # rat/agy_usage.py's quota probes


def quota_probe_pids(procs: list[Proc]) -> set[int]:
    """RAT's own quota probe (rat/agy_usage.py) and everything it starts, MCP servers included, among `procs`
    (RAT's processes, parents before children, as `descendants` lists them)."""
    out: set[int] = set()
    for p in procs:
        if p.ppid in out or any(m in p.command for m in _PROBE_MARKERS):
            out.add(p.pid)
    return out
