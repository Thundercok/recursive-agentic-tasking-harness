"""What is pasted into the prompt, as a short label while typing: `[pasted #1 · 40 lines]` for long text, whose block is
sent in full, and `[image #1 · 1512×982]` for a picture, which is sent as an `@file`."""
from __future__ import annotations

import re
import uuid
from pathlib import Path

from rat import images
from rat.image_info import image_size

PASTE_LINES = 8     # a paste this long (or longer than PASTE_CHARS) is folded
PASTE_CHARS = 800

_BLOCK = re.compile(r"<pasted id=([0-9a-f]{6})>\n(.*?)\n</pasted \1>", re.DOTALL)
_KEPT_IMAGE = re.compile(r"(?<!\S)@(?:\\ |\S)*/images/[0-9a-f]{12}\.\w+")  # see rat.images.keep
_RECALLED = re.compile(r"(?<!\S)@(?:\\ |\S)*/recalled/[\w-]+\.md")  # see /recall


class PasteBox:
    """Pastes folded in this shell session. A label recalled from history still expands until the shell restarts."""

    def __init__(self) -> None:
        self._pastes: dict[str, str] = {}
        self._images: dict[str, str] = {}

    def add_image(self, kept: Path) -> str:
        """The label for a picture kept by `rat.images`."""
        info = image_size(kept)
        label = f"[image #{len(self._images) + 1}{f' · {info[1]}×{info[2]}' if info else ''}]"
        self._images[label] = "@" + str(kept).replace(" ", "\\ ")
        return label

    def fold(self, text: str, images_dir: Path | None = None) -> str:
        """The text to put in the input line: the paste itself when short, else a label. With `images_dir`, the path
        of a picture (a file dropped on the terminal) becomes a label too, and a copy is kept there."""
        n_lines = len(text.strip("\n").split("\n"))
        if n_lines < PASTE_LINES and len(text) < PASTE_CHARS:
            return text if images_dir is None else images.replace_paths(text, images_dir, self.add_image)
        size = f"{n_lines} lines" if n_lines > 1 else f"{len(text)} chars"
        label = f"[pasted #{len(self._pastes) + 1} · {size}]"
        self._pastes[label] = text.strip("\n")
        return label

    def expand(self, line: str) -> str:
        for label, text in self._pastes.items():
            if label in line:
                tag = uuid.uuid4().hex[:6]
                line = line.replace(label, f"<pasted id={tag}>\n{text}\n</pasted {tag}>")
        for label, ref in self._images.items():
            line = line.replace(label, ref)
        return line


def collapse(text: str) -> str:
    """For display and titles: each pasted block or picture as a one-line label."""
    def _label(m: re.Match[str]) -> str:
        n = m.group(2).count("\n") + 1
        return f"[pasted · {n} lines]" if n > 1 else f"[pasted · {len(m.group(2))} chars]"

    return _RECALLED.sub("[recalled chat]", _KEPT_IMAGE.sub("[image]", _BLOCK.sub(_label, text)))


def is_paste_label(line: str) -> bool:
    """Is this line only `[pasted · 8 lines]`? That names nothing."""
    return bool(re.fullmatch(r"\[pasted · \d+ (?:lines|chars)\]", line.strip()))


def headline(text: str) -> str:
    """One line that says what a prompt is about: its first line, or the first line of the paste it starts with."""
    first = next((ln.strip() for ln in collapse(text).splitlines() if ln.strip()), "")
    if is_paste_label(first) and (block := _BLOCK.search(text)) is not None:
        first = next((ln.strip().lstrip("#").strip() for ln in block.group(2).splitlines() if ln.strip(" #")), first)
    return " ".join(first.split())


def strip_pasted(text: str) -> str:
    """Only what the user typed (pasted logs must not steer the repo radar)."""
    return _BLOCK.sub(" ", text)
