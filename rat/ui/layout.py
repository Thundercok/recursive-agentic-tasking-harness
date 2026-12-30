"""The one layout command output uses: a title, aligned rows, a hint, all indented two columns and never wrapped."""
from __future__ import annotations

import shutil

from rat.style import BOLD, C_ACCENT, C_MUTED, RESET
from rat.ui.theme import _fit, _pad, _vis_len


def screen(title: str, rows: list[tuple[str, str]], *, note: str = "", hint: str = "", cols: int | None = None) -> str:
    """`title · note`, then one line per (name, value), then the hint. A row with no name prints its value as is."""
    width = (cols or shutil.get_terminal_size((100, 24)).columns) - 1
    name_w = max((_vis_len(n) for n, _ in rows), default=0)
    lines = [f"  {BOLD}{title}{RESET}" + (f" {C_MUTED}·{RESET} {note}" if note else "")]
    lines += [f"  {C_ACCENT}{_pad(n, name_w)}{RESET}  {v}" if n else f"  {v}" for n, v in rows]
    if hint:
        lines.append(f"  {C_MUTED}{hint}{RESET}")
    return "\n".join(_fit(ln, width) if ln.strip() else "" for ln in lines)


_LAST_TERM_TITLE = ""


def set_terminal_title(title: str) -> None:
    import sys

    global _LAST_TERM_TITLE
    from rat.config import env_first

    if env_first("RAT_NO_TITLE", "WAKEUP_NO_TITLE") == "1":
        return
    out = getattr(sys, "__stdout__", None)
    if out is None or not out.isatty():
        return
    if title == _LAST_TERM_TITLE:
        return
    _LAST_TERM_TITLE = title
    try:
        out.write(f"\033]0;{title}\007")
        out.flush()
    except OSError:
        pass
