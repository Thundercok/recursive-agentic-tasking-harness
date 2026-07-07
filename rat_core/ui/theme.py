"""Colors, layout constants and width helpers shared by every shell surface."""
from __future__ import annotations

import re

from rich.theme import Theme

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
C_BRIGHT = "\033[97m"
C_TEXT = "\033[38;5;252m"
C_MUTED = "\033[38;5;245m"
C_RULE = "\033[38;5;239m"
C_ACCENT = "\033[38;5;81m"
C_OK = "\033[38;5;114m"
C_WARN = "\033[38;5;221m"
C_DANGER = "\033[1;38;5;203m"
C_ARCH = "\033[38;5;183m"
C_ASK = "\033[38;5;117m"

MODE_COLORS: dict[str, str] = {
    "build": "38;5;114",
    "plan": "38;5;221",
    "architect": "38;5;183",
    "ask": "38;5;117",
}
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
