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
