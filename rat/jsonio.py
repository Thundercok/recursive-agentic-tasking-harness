"""Atomic JSON writes shared by the stores."""
from __future__ import annotations

import json
import os
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

try:
    import fcntl
except ImportError:  # Windows: thread lock only
    fcntl = None  # type: ignore[assignment]

WRITE_LOCK = threading.RLock()
_FILE_LOCKS: dict[str, threading.RLock] = {}
_FILE_LOCKS_GUARD = threading.Lock()
_held = threading.local()


@contextmanager
def file_lock(path: Path, lock_file: Path | None = None) -> Iterator[None]:
    """Hold `path` for a read-modify-write: a per-file thread lock plus an flock on `<path>.lock` for other processes.

    Reentrant within one thread; the flock is taken only by the outermost holder. `lock_file` puts the flock
    somewhere else, for files whose folder shouldn't get a stray `.lock` (a project's own settings).
    """
    key = os.path.abspath(path)
    with _FILE_LOCKS_GUARD:
        lk = _FILE_LOCKS.setdefault(key, threading.RLock())
    with lk:
        depth: dict[str, int] = getattr(_held, "depth", None) or {}
        _held.depth = depth
        if depth.get(key, 0) or fcntl is None:
            depth[key] = depth.get(key, 0) + 1
            try:
                yield
            finally:
                depth[key] -= 1
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(lock_file or f"{key}.lock", "a") as fh:
            fcntl.flock(fh, fcntl.LOCK_EX)
            depth[key] = 1
            try:
                yield
            finally:
                depth[key] = 0
                fcntl.flock(fh, fcntl.LOCK_UN)


def atomic_write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{threading.get_ident()}")
    with WRITE_LOCK:
        tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)


_MISSING = object()


def merge3(base: dict, ours: dict, theirs: dict, depth: int = 2) -> dict:
    """`theirs` with the keys `ours` changed since `base` put in (a delete too). Down to `depth` levels of dicts, so
    two processes that each changed one entry of the same map both keep theirs."""
    out = dict(theirs)
    for k in base.keys() | ours.keys():
        b, o = base.get(k, _MISSING), ours.get(k, _MISSING)
        if b == o:
            continue  # we did not change it: whatever is on disk stands
        t = theirs.get(k, _MISSING)
        if depth > 1 and isinstance(o, dict) and isinstance(t, dict) and isinstance(b, (dict, type(_MISSING))):
            out[k] = merge3(b if isinstance(b, dict) else {}, o, t, depth - 1)
        elif o is _MISSING:
            out.pop(k, None)
        else:
            out[k] = o
    return out


def read_json_dict(path: Path) -> dict:
    """The JSON object in `path`; {} when it is missing, unreadable or not an object."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def merge_write_json(path: Path, base: dict, ours: dict, depth: int = 2) -> dict:
    """Write our changes since `base` into `path` without undoing what another process wrote there since. Returns
    what was written."""
    with file_lock(path):
        merged = merge3(base, ours, read_json_dict(path), depth)
        atomic_write_json(path, merged)
    return merged


def jsonl_lines(text: str) -> list[str]:
    """The lines of a JSONL file. str.splitlines() also breaks on U+2028, U+2029, U+0085 and other
    separators that json.dumps(ensure_ascii=False) leaves inside a row, which cut such a row in two."""
    lines = text.split("\n")
    if lines and lines[-1] == "":  # like splitlines(): a final newline adds no empty line
        lines.pop()
    return [ln[:-1] if ln.endswith("\r") else ln for ln in lines]


def tail_lines(fp: Path, n: int, chunk: int = 65536) -> tuple[list[str], bool]:
    """About the last `n` non-empty lines of `fp`, and whether that is the whole file."""
    with fp.open("rb") as fh:
        fh.seek(0, os.SEEK_END)
        pos = fh.tell()
        parts: list[bytes] = []
        newlines = 0
        step_size = max(1, chunk)
        while pos > 0 and newlines <= n + 1:
            step = min(step_size, pos)
            pos -= step
            fh.seek(pos)
            data = fh.read(step)
            parts.append(data)
            newlines += data.count(b"\n")
            step_size = min(step_size * 2, 4 * 1024 * 1024)
    buf = b"".join(reversed(parts)) if parts else b""
    lines = [ln for ln in jsonl_lines(buf.decode("utf-8", errors="ignore")) if ln.strip()]
    if pos > 0:
        lines = lines[1:]  # the first piece may start mid-line
    return lines[-n:] if pos > 0 else lines, pos == 0
