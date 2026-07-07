"""Authoritative Antigravity quota via `agy -p "/usage"` (replaces token-count guessing)."""
from __future__ import annotations

import re
import subprocess

_LINE = re.compile(
    r"^(Gemini Models|Claude and GPT models)\s+(Weekly|Five Hour) Limit Remaining\s+(\d+)%|"
    r"^(Gemini Models|Claude and GPT models)\s+(Weekly|Five Hour) Limit Remaining\s+disabled",
    re.M,
)
_LANE = {"Gemini Models": "agy-gemini", "Claude and GPT models": "agy-claude"}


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
