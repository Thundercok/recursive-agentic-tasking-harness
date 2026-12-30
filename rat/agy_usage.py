"""Authoritative Antigravity quota via `agy -p "/usage"` (replaces token-count guessing)."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time

from rat.config import env_first
from rat.log import warn
from datetime import datetime, timedelta, timezone
from typing import Callable

_LINE = re.compile(
    r"^(Gemini Models|Claude and GPT models)\s+(Weekly|Five Hour) Limit Remaining\s+(\d+)%([^\n]*)|"
    r"^(Gemini Models|Claude and GPT models)\s+(Weekly|Five Hour) Limit Remaining\s+disabled",
    re.M,
)
# The reset column as `agy /usage` prints it: "2026-12-13 11:02 +07" (local time plus a UTC offset in hours).
_RESET = re.compile(r"^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) ([+-])(\d{2})(?::?(\d{2}))?$")
_LANE = {"Gemini Models": "agy-gemini", "Claude and GPT models": "agy-claude"}
_SYNC_LOCK = threading.Lock()
_SYNC_IN_FLIGHT = False
_LAST_ATTEMPT_TS = 0.0


def parse_reset_time(text: str | None) -> int | None:
    """Epoch seconds for a reset column like "2026-12-13 11:02 +07" or ISO-8601 "2027-01-03T04:02:53Z"; None when absent."""
    raw = (text or "").strip()
    if not raw:
        return None
    m = _RESET.match(raw)
    if m:
        year, month, day, hour, minute, sign, off_h, off_m = m.groups()
        offset = timedelta(hours=int(off_h), minutes=int(off_m or 0))
        try:
            local = datetime(int(year), int(month), int(day), int(hour), int(minute),
                             tzinfo=timezone(-offset if sign == "-" else offset))
        except ValueError:
            return None
        return int(local.timestamp())
    try:
        iso = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
        dt = datetime.fromisoformat(iso)
        if dt.tzinfo is None:
            return None
        return int(dt.timestamp())
    except ValueError:
        return None


def parse_usage(text: str) -> dict[str, dict[str, int | None]]:
    """Return {lane: {"seven_day_rem", "five_hour_rem", "seven_day_resets_at", "five_hour_resets_at"}}.

    Remaining values are percentages; reset values are epoch seconds. Each is None when the line is missing,
    the window is disabled, or the reset column is absent or unreadable.
    """
    out: dict[str, dict[str, int | None]] = {}
    for m in _LINE.finditer(text):
        if m.group(1):
            group, window, pct, reset = m.group(1), m.group(2), m.group(3), m.group(4)
        else:
            group, window, pct, reset = m.group(5), m.group(6), None, None
        prefix = "seven_day" if window == "Weekly" else "five_hour"
        row = out.setdefault(_LANE[group], {
            "seven_day_rem": None, "five_hour_rem": None, "seven_day_resets_at": None, "five_hour_resets_at": None,
        })
        row[f"{prefix}_rem"] = int(pct) if pct is not None else None
        row[f"{prefix}_resets_at"] = parse_reset_time(reset)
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
        store.write_agy_limit(
            lane, d7, h5,
            seven_day_resets_at=v.get("seven_day_resets_at"),
            five_hour_resets_at=v.get("five_hour_resets_at"),
        )
        saved[lane] = (d7, h5)
    return saved


def sync_claude_to_store(store, timeout: float = 30.0) -> tuple[float | None, float | None] | None:
    """Read Claude Code's live limits from a one-word `claude -p` call and persist them to `store`.

    Claude Code 2.1.x only reports limits as a `rate_limit_event` on stream-json; the plain JSON
    result no longer carries them. Returns `(seven_day_rem, five_hour_rem)`, or `None` if `claude`
    is missing or reported no limits.
    """
    from rat.quota_store import claude_usage_from_event

    if not shutil.which("claude"):
        return None
    r = subprocess.run(
        [
            "claude", "-p", "ok",
            "--output-format", "stream-json", "--verbose",
            "--model", "haiku",
            "--max-turns", "1",
            "--no-session-persistence",
        ],
        capture_output=True,
        text=True,
        timeout=timeout,
        cwd=tempfile.gettempdir(),  # outside any project: no CLAUDE.md or repo context, so the probe stays tiny
    )
    # The limits arrive as an event before the reply, so keep them even when the call itself fails (for example
    # when the model reaches for a tool and hits --max-turns 1).
    if not r.stdout.strip():
        return None
    snap: dict = {}
    for line in r.stdout.splitlines():
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        snap.update(claude_usage_from_event(ev) or {})
    if not snap:
        return None
    store.save_claude_usage(snap)
    h5_out, d7_out = store.read_claude_limits()
    return (d7_out, h5_out) if (d7_out is not None or h5_out is not None) else None


_CLAUDE_SYNC_INTERVAL = 1200.0  # each probe is one tiny haiku call, so keep it rare


def maybe_sync_async(
    store,
    on_done: Callable[[], None] | None = None,
    *,
    min_interval: float = 180.0,
    claude_interval: float = _CLAUDE_SYNC_INTERVAL,
) -> bool:
    """Kick off a non-blocking background quota sync for whichever cached limits are stale.

    agy: `agy -p /usage` when `agy_limits.json` is older than `min_interval`.
    Claude: a one-word haiku probe when `claude_limits.json` is older than `claude_interval`,
    since most Claude use happens outside RAT (other Claude Code sessions) and never reaches its cache.
    """
    global _SYNC_IN_FLIGHT, _LAST_ATTEMPT_TS
    if os.environ.get("PYTEST_CURRENT_TEST") or env_first("RAT_NO_QUOTA_SYNC", "WAKEUP_NO_QUOTA_SYNC") == "1":
        return False
    now = time.time()
    with _SYNC_LOCK:
        if _SYNC_IN_FLIGHT or (now - _LAST_ATTEMPT_TS) < min_interval:
            return False
        need_agy = True
        try:
            raw = store.read_agy_limits()
            newest = max(
                (float(v.get("updated_at") or 0) for k, v in raw.items() if k in ("agy-claude", "agy-gemini") and isinstance(v, dict)),
                default=0.0,
            )
            need_agy = (now - newest) >= min_interval
        except Exception:
            warn("agy_usage: could not read quota freshness")
        c_age = store.claude_limits_age()
        need_claude = bool(shutil.which("claude")) and (c_age is None or c_age >= claude_interval)
        if not (need_agy or need_claude):
            _LAST_ATTEMPT_TS = now
            return False
        _SYNC_IN_FLIGHT = True
        _LAST_ATTEMPT_TS = now

    def _run() -> None:
        global _SYNC_IN_FLIGHT
        changed = False
        try:
            if need_agy:
                try:
                    changed = bool(sync_to_store(store, timeout=20.0)) or changed
                except Exception:
                    warn("agy_usage: agy quota sync failed")
            if need_claude:
                try:
                    changed = sync_claude_to_store(store, timeout=45.0) is not None or changed
                except Exception:
                    warn("agy_usage: claude quota sync failed")
            if changed and on_done is not None:
                on_done()
        finally:
            with _SYNC_LOCK:
                _SYNC_IN_FLIGHT = False

    threading.Thread(target=_run, name="quota-sync", daemon=True).start()
    return True
