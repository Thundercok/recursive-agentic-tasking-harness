"""Long pasted text: a short `[pasted #1 · 40 lines]` label while typing, the full text in a marked block when sent."""
from __future__ import annotations

import re
import uuid

PASTE_LINES = 8     # a paste this long (or longer than PASTE_CHARS) is folded
PASTE_CHARS = 800

_BLOCK = re.compile(r"<pasted id=([0-9a-f]{6})>\n(.*?)\n</pasted \1>", re.DOTALL)


class PasteBox:
    """Pastes folded in this shell session. A label recalled from history still expands until the shell restarts."""

    def __init__(self) -> None:
        self._pastes: dict[str, str] = {}

    def fold(self, text: str) -> str:
        """The text to put in the input line: the paste itself when short, else a label."""
        n_lines = len(text.strip("\n").split("\n"))
        if n_lines < PASTE_LINES and len(text) < PASTE_CHARS:
            return text
        size = f"{n_lines} lines" if n_lines > 1 else f"{len(text)} chars"
        label = f"[pasted #{len(self._pastes) + 1} · {size}]"
        self._pastes[label] = text.strip("\n")
        return label

    def expand(self, line: str) -> str:
        for label, text in self._pastes.items():
            if label in line:
                tag = uuid.uuid4().hex[:6]
                line = line.replace(label, f"<pasted id={tag}>\n{text}\n</pasted {tag}>")
        return line


def collapse(text: str) -> str:
    """For display and titles: each pasted block as a one-line label."""
    def _label(m: re.Match[str]) -> str:
        n = m.group(2).count("\n") + 1
        return f"[pasted · {n} lines]" if n > 1 else f"[pasted · {len(m.group(2))} chars]"

    return _BLOCK.sub(_label, text)


def strip_pasted(text: str) -> str:
    """Only what the user typed (pasted logs must not steer the repo radar)."""
    return _BLOCK.sub(" ", text)
