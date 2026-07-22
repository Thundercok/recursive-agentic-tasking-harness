"""Desktop banner and sound for background chats, per-event switches, and a long-turn threshold.

A banner goes out only when the chat is not the one on screen and the terminal is not the
frontmost app. Delivery is macOS-only (osascript); elsewhere nothing is sent.
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
from typing import Any

EVENTS: dict[str, str] = {
    "done": "a chat finished a turn",
    "failed": "a chat's turn failed",
    "check_failed": "the project check still fails after a turn",
    "needs_you": "a chat is asking you something",
    "job_finished": "a background job finished",
    "quota_low": "an agent's quota is used up",
}
TURN_EVENTS = frozenset({"done", "failed", "check_failed", "needs_you"})  # the long-turn threshold applies here
DEFAULT_MIN_SECONDS = 30

# TERM_PROGRAM -> the app name macOS reports as frontmost. Unknown terminals count as not focused.
_TERM_APPS = {
    "Apple_Terminal": "Terminal",
    "iTerm.app": "iTerm2",
    "WarpTerminal": "Warp",
    "ghostty": "Ghostty",
    "WezTerm": "WezTerm",
    "vscode": "Code",
}

_quota_blocked: set[str] = set()  # pools already announced; cleared when the pool is usable again


def _cfg(state: Any) -> dict[str, Any]:
    raw = getattr(state, "notify", None)
    return raw if isinstance(raw, dict) else {}


def event_on(state: Any, event: str) -> bool:
    return bool(_cfg(state).get("events", {}).get(event, True))


def min_seconds(state: Any) -> int:
    try:
        return max(0, int(_cfg(state).get("min_seconds", DEFAULT_MIN_SECONDS)))
    except (TypeError, ValueError):
        return DEFAULT_MIN_SECONDS


def set_event(state: Any, event: str, on: bool) -> None:
    cfg = dict(_cfg(state))
    events = dict(cfg.get("events") or {})
    events[event] = bool(on)
    cfg["events"] = events
    state.notify = cfg


def set_min_seconds(state: Any, seconds: int) -> None:
    cfg = dict(_cfg(state))
    cfg["min_seconds"] = max(0, int(seconds))
    state.notify = cfg


def should_notify(state: Any, event: str, duration: float | None = None) -> bool:
    """Switched on, and for turn events, the turn ran longer than the threshold."""
    if not event_on(state, event):
        return False
    if event in TURN_EVENTS and duration is not None and duration < min_seconds(state):
        return False
    return True


def _frontmost(prop: str = "name") -> str:
    """`name` or `bundle identifier` of the frontmost app; "" when osascript fails or is not allowed."""
    try:
        out = subprocess.run(
            ["osascript", "-e", f'tell application "System Events" to get {prop} of first application process whose frontmost is true'],
            capture_output=True, text=True, timeout=3,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return out.stdout.strip()


def _frontmost_app() -> str:
    return _frontmost("name")


def _frontmost_bundle() -> str:
    return _frontmost("bundle identifier")


def terminal_focused() -> bool:
    if sys.platform != "darwin":
        return False
    # macOS gives every app's children its bundle id, so this also works for Cursor, tmux, and others.
    bundle = os.environ.get("__CFBundleIdentifier", "")
    if bundle:
        return _frontmost_bundle().lower() == bundle.lower()
    app = _TERM_APPS.get(os.environ.get("TERM_PROGRAM", ""))
    return bool(app) and _frontmost_app() == app


def _esc(text: str) -> str:
    return text.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


def _banner(title: str, body: str) -> None:
    script = f'display notification "{_esc(body)}" with title "{_esc(title)}" sound name "Glass"'
    try:
        subprocess.run(["osascript", "-e", script], capture_output=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        pass


def _deliver(title: str, body: str) -> None:
    if not terminal_focused():
        _banner(title, body)


def _spawn(title: str, body: str) -> None:
    """Runs off the UI thread: osascript takes a moment and must not stall a repaint."""
    threading.Thread(target=_deliver, args=(title, body), daemon=True).start()


def notify_away(state: Any, event: str, title: str, body: str, duration: float | None = None) -> bool:
    """Send a banner if this event is on (and long enough). True when a banner was started."""
    if sys.platform != "darwin" or not should_notify(state, event, duration):
        return False
    _spawn(title, body)
    return True


def quota_blocked(state: Any, pool: str | None, blocked: bool) -> None:
    """Announce a pool once when it runs out; forget it when it is usable again."""
    if not pool:
        return
    if not blocked:
        _quota_blocked.discard(pool)
        return
    if pool in _quota_blocked:
        return
    _quota_blocked.add(pool)
    notify_away(state, "quota_low", "RAT", f"{pool} quota is used up")


def describe(state: Any) -> list[tuple[str, bool]]:
    """(event, on) for each event, in EVENTS order."""
    return [(name, event_on(state, name)) for name in EVENTS]
