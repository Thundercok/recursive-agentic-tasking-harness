"""Layout constants and width helpers shared by every shell surface; re-exports the palette."""
from __future__ import annotations

import re

from rich.theme import Theme

from rat_core.style import (  # noqa: F401  (re-exported: the palette lives in rat_core.style)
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
CYCLE_AGENTS: list[str | None] = [None, "agy-cheap", "agy-claude", "agy-gemini", "claude", "codex", "ollama"]
EFFORT_LEVELS: tuple[str, ...] = ("low", "medium", "high", "xhigh", "max")
MODE_ORDER: tuple[str, ...] = ("build", "plan", "architect", "ask")
AGENT_MODES: tuple[tuple[str, str], ...] = (
    ("build", "read/write & shell execution (default)"),
    ("plan", "read-only analysis & step-by-step plan (enforced)"),
    ("architect", "read-only system design & trade-offs (enforced)"),
    ("ask", "read-only Q&A, no file edits (enforced)"),
)
MODE_COLORS = MODE_STYLES  # old name, kept for importers
RUNTIME_MODELS: dict[str, list[str]] = {
    "agy-claude": ["default", "claude-sonnet-5-5-medium", "claude-sonnet-5-5-low"],
    "agy-gemini": ["default", "gemini-4-carbon-medium", "gemini-4-hydrogen-low"],
    "agy-cheap": ["default", "gemini-4-hydrogen-low", "claude-sonnet-5-5-low"],
    "claude": ["default", "sonnet", "opus", "haiku"],
    "codex": ["default"],
    "ollama": ["default", "qwen3:4b-instruct", "gemma4:e4b", "qwen3:4b", "qwen2.5:1.5b"],
}

_ANSI_VIS_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_INTERNAL_TAG_LINE_RE = re.compile(r"^\s*\[/?SESSION STATE LEDGER[^\]]*\]\s*$", re.MULTILINE)
_INLINE_LEDGER_TAG_RE = re.compile(r"\s*\[/?SESSION STATE LEDGER[^\]]*\]\s*")
_MD_THEME = Theme({
    "markdown.h1": "bold #87d7ff",
    "markdown.h2": "bold #87d7ff",
    "markdown.h3": "bold #ffd75f",
    "markdown.code": "#a5d6ff",
    "markdown.item.bullet": "bold #5fd7ff",
    "markdown.block_quote": "italic #9ca3af",
    "markdown.hr": "#4e4e4e",
})


def _vis_len(s: str) -> int:
    return len(_ANSI_VIS_RE.sub("", s))


def _format_duration(secs: float) -> str:
    s = max(0, int(secs))
    if s >= 60:
        return f"{s // 60}m {s % 60}s"
    return f"{secs:.1f}s"


def _fit(line: str, width: int) -> str:
    """Never let a dock row reach the window edge: a wrapped row breaks prompt_toolkit's redraw."""
    if _vis_len(line) <= width:
        return line
    plain = re.sub(r"\033\[[0-9;]*m", "", line)
    return plain[: max(1, width - 1)] + "…"
