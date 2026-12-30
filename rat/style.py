"""The shell's only color palette. Every terminal color in rat comes from here.

Styles are named by role, not by color, so a restyle is a change to this file alone:

    C_TEXT    body text            C_OK      success, verified, additions
    C_BRIGHT  titles, names        C_WARN    warnings, low confidence, queued
    C_MUTED   hints, meta, dim     C_ERROR   errors, deletions
    C_FAINT   placeholders         C_DANGER  blocked, stop-the-line (bold)
    C_RULE    separators           C_ACCENT  the active thing, prompts, info
    C_ARCH / C_ASK                 mode colors, reused for secondary labels

Set NO_COLOR (https://no-color.org) to turn every style into an empty string; TERM=dumb does
the same unless FORCE_COLOR is set.
This module imports nothing from rat, so anything (health.py, token_diet.py) can use it.
"""
from __future__ import annotations

import os

ENABLED: bool = not os.environ.get("NO_COLOR") and (
    os.environ.get("TERM") != "dumb" or bool(os.environ.get("FORCE_COLOR"))
)


def _sgr(code: str) -> str:
    return f"\033[{code}m" if ENABLED else ""


def sgr(*parts: str) -> str:
    """One escape for several SGR parts, such as "38;5;220" and "48;5;234"; empty under NO_COLOR."""
    return _sgr(";".join(parts)) if parts else ""


RESET = _sgr("0")
BOLD = _sgr("1")
REVERSE = _sgr("7")

C_BRIGHT = _sgr("97")
# Greys are one step lighter than a solid-black palette would need: macOS Terminal's own profiles (Basic, Clear Dark)
# are translucent black over the wallpaper, where 239 and 242 fell to about 1:1 and 2:1 contrast and disappeared.
C_TEXT = _sgr("38;5;254")
C_MUTED = _sgr("38;5;249")
C_FAINT = _sgr("38;5;246")
C_RULE = _sgr("38;5;243")
C_ACCENT = _sgr("38;5;81")
C_OK = _sgr("38;5;114")
C_WARN = _sgr("38;5;221")
C_ERROR = _sgr("38;5;203")
C_DANGER = _sgr("1;38;5;203")
C_ARCH = _sgr("38;5;183")
C_ASK = _sgr("38;5;117")

MODE_STYLES: dict[str, str] = {
    "auto": C_ACCENT,
    "build": C_OK,
    "plan": C_WARN,
    "architect": C_ARCH,
    "ask": C_ASK,
}


def paint(text: str, style: str) -> str:
    """`style` + text + reset; plain text when colors are off."""
    return f"{style}{text}{RESET}" if style else text


_SUB_BLOCKS = (" ", "▏", "▎", "▍", "▌", "▋", "▊", "▉", "█")


def smooth_bar(remaining_pct: float, width: int = 10) -> str:
    """80-step sub-block progress bar (visibly moves on every ~1.25% change)."""
    clamped = max(0.0, min(100.0, remaining_pct))
    eighths = round((clamped / 100.0) * width * 8)
    full, rem = divmod(eighths, 8)
    if full >= width:
        return "█" * width
    if rem > 0:
        return ("█" * full) + _SUB_BLOCKS[rem] + ("░" * (width - full - 1))
    return ("█" * full) + ("░" * (width - full))
