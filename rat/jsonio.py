"""Atomic JSON writes shared by the stores."""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path

WRITE_LOCK = threading.RLock()


def atomic_write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{threading.get_ident()}")
    with WRITE_LOCK:
        tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
