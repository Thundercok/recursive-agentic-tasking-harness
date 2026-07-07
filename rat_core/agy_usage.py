"""Authoritative Antigravity quota via `agy -p "/usage"` (replaces token-count guessing)."""
from __future__ import annotations

import os
import re
import subprocess
import threading
import time
from typing import Callable

_LINE = re.compile(
    r"^(Gemini Models|Claude and GPT models)\s+(Weekly|Five Hour) Limit Remaining\s+(\d+)%|"
    r"^(Gemini Models|Claude and GPT models)\s+(Weekly|Five Hour) Limit Remaining\s+disabled",
    re.M,
)
_LANE = {"Gemini Models": "agy-gemini", "Claude and GPT models": "agy-claude"}
_SYNC_LOCK = threading.Lock()
_SYNC_IN_FLIGHT = False
_LAST_ATTEMPT_TS = 0.0


def parse_usage(text: str) -> dict[str, dict[str, int | None]]:
    """Return {lane: {"seven_day_rem": int|None, "five_hour_rem": int|None}}."""
    out: dict[str, dict[str, int | None]] = {}
    for m in _LINE.finditer(text):
        group, window, pct = (m.group(1), m.group(2), m.group(3)) if m.group(1) else (m.group(4), m.group(5), None)
        key = "seven_day_rem" if window == "Weekly" else "five_hour_rem"
        out.setdefault(_LANE[group], {"seven_day_rem": None, "five_hour_rem": None})[key] = (
            int(pct) if pct is not None else None
        )
    return out


def fetch_usage(timeout: float = 30.0) -> dict[str, dict[str, int | None]]:
    r = subprocess.run(["agy", "-p", "/usage"], capture_output=True, text=True, timeout=timeout)
    return parse_usage(r.stdout)


def sync_to_store(store, timeout: float = 30.0) -> dict[str, tuple[int, int | None]]:
    """Fetch authoritative Antigravity quotas and persist them to `store`."""
    usage = fetch_usage(timeout=timeout)
    saved: dict[str, tuple[int, int | None]] = {}
    for lane, v in usage.items():
        d7 = v["seven_day_rem"]
        if d7 is None:
            continue
        h5 = v["five_hour_rem"]
        if h5 is None and d7 == 0:
            h5 = 0  # exhausted week pauses the 5h window
        store.write_agy_limit(lane, d7, h5)
        saved[lane] = (d7, h5)
    return saved


def maybe_sync_async(
    store,
    on_done: Callable[[], None] | None = None,
    *,
    min_interval: float = 180.0,
) -> bool:
    """Kick off a non-blocking background `agy -p /usage` sync if cached limits are stale."""
    global _SYNC_IN_FLIGHT, _LAST_ATTEMPT_TS
    if os.environ.get("PYTEST_CURRENT_TEST") or os.environ.get("WAKEUP_NO_QUOTA_SYNC") == "1":
        return False
    now = time.time()
    with _SYNC_LOCK:
        if _SYNC_IN_FLIGHT or (now - _LAST_ATTEMPT_TS) < min_interval:
            return False
        # Skip if agy_limits.json was already synced recently by another process or /quota sync.
        try:
            raw = store.read_agy_limits()
            newest = max(
                (float(v.get("updated_at") or 0) for k, v in raw.items() if k in ("agy-claude", "agy-gemini") and isinstance(v, dict)),
                default=0.0,
            )
            if (now - newest) < min_interval:
                _LAST_ATTEMPT_TS = newest
                return False
        except Exception:
            pass
        _SYNC_IN_FLIGHT = True
        _LAST_ATTEMPT_TS = now

    def _run() -> None:
        global _SYNC_IN_FLIGHT
        try:
            if sync_to_store(store, timeout=20.0) and on_done is not None:
                on_done()
        except Exception:
            pass
        finally:
            with _SYNC_LOCK:
                _SYNC_IN_FLIGHT = False

    threading.Thread(target=_run, name="agy-quota-sync", daemon=True).start()
    return True
