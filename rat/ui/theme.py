"""Layout constants and width helpers shared by every shell surface; re-exports the palette."""
from __future__ import annotations

import re

from rich.theme import Theme

from rat.lanes import LANES, model_choices
from rat.style import (  # noqa: F401  (re-exported: the palette lives in rat.style)
    BOLD,
    C_ACCENT,
    C_ARCH,
    C_ASK,
    C_BRIGHT,
    C_DANGER,
    C_ERROR,
    C_FAINT,
    C_MUTED,
    C_OK,
    C_RULE,
    C_TEXT,
    C_WARN,
    MODE_STYLES,
    RESET,
    REVERSE,
    paint,
)

SPINNER_FRAMES = ("⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏")
EFFORT_LEVELS: tuple[str, ...] = ("low", "medium", "high", "xhigh", "max")
MODE_ORDER: tuple[str, ...] = ("auto", "build", "plan", "architect", "ask")
AGENT_MODES: tuple[tuple[str, str], ...] = (
    ("auto", "picks build / plan / architect / ask for each prompt"),
    ("build", "read/write & shell execution (default)"),
    ("plan", "read-only analysis & step-by-step plan (enforced)"),
    ("architect", "read-only system design & trade-offs (enforced)"),
    ("ask", "read-only Q&A, no file edits (enforced)"),
)
MODE_COLORS = MODE_STYLES  # old name, kept for importers
RUNTIME_MODELS: dict[str, list[str]] = {ln.name: model_choices(ln) for ln in LANES if ln.pickable}

_ANSI_VIS_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]|\x1b\]8;[^\x1b\x07]*(?:\x1b\\|\x07)")
_INTERNAL_TAG_LINE_RE = re.compile(r"^\s*\[/?(?:SESSION STATE LEDGER|PROJECT INSTRUCTIONS)[^\]]*\]\s*$", re.MULTILINE)
_INLINE_LEDGER_TAG_RE = re.compile(r"\s*\[/?(?:SESSION STATE LEDGER|PROJECT INSTRUCTIONS)[^\]]*\]\s*")
_MD_THEME = Theme({
    "markdown.h1": "bold #87d7ff",
    "markdown.h2": "bold #87d7ff",
    "markdown.h3": "bold #ffd75f",
    "markdown.code": "#a5d6ff",
    "markdown.item.bullet": "bold #5fd7ff",
    "markdown.block_quote": "italic #9ca3af",
    "markdown.hr": "#767676",  # 243, as C_RULE
})


_CHAT_COLOURS = (C_ACCENT, C_OK, C_WARN, C_ARCH, C_ASK)


def chat_colour(key: str) -> str:
    """A colour per chat, the same every time, so the prompt tells chats apart at a glance."""
    import zlib

    return _CHAT_COLOURS[zlib.crc32(key.encode()) % len(_CHAT_COLOURS)]


def _vis_len(s: str) -> int:
    """Terminal columns the text takes: wide glyphs (emoji, CJK) count 2, combining marks 0."""
    from wcwidth import wcswidth

    plain = _ANSI_VIS_RE.sub("", s)
    w = wcswidth(plain)
    return w if w >= 0 else len(plain)


def _pad(text: str, width: int) -> str:
    """Cut to `width` terminal columns and pad to exactly that many: `{title:<38}` padded by characters, so a
    CJK or emoji title pushed the columns after it out of line."""
    if _vis_len(text) > width:
        from wcwidth import wcwidth

        out, used = [], 0
        for ch in text:
            w = max(0, wcwidth(ch))
            if used + w > max(0, width - 1):
                break
            out.append(ch)
            used += w
        text = "".join(out) + "…"
    return text + " " * max(0, width - _vis_len(text))


def _format_duration(secs: float) -> str:
    s = max(0, int(secs))
    if s >= 60:
        return f"{s // 60}m {s % 60}s"
    return f"{secs:.1f}s"


def _fit(line: str, width: int) -> str:
    """Never let a dock row reach the window edge: a wrapped row breaks prompt_toolkit's redraw."""
    if _vis_len(line) <= width:
        return line
    from wcwidth import wcwidth

    plain = re.sub(r"\033\[[0-9;]*m", "", line)
    out, used, room = [], 0, max(1, width - 1)
    for ch in plain:  # by columns: cutting by characters left a row of CJK or emoji twice as wide as the window
        w = max(0, wcwidth(ch))
        if used + w > room:
            break
        out.append(ch)
        used += w
    return "".join(out) + "…"
