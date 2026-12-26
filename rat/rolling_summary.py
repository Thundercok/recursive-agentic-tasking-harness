"""Fold turns that aged out of the prompt window into one short running summary.

The summary replaces replaying old turns, so a long chat costs a fixed number of tokens.
Uses the local Ollama model when present (free); otherwise appends one line per turn.
"""
from __future__ import annotations

import re
import shutil
import subprocess

from rat.pastes import collapse
from rat.ask import plain_reply

SUMMARY_CAP = 1500  # chars; oldest content drops first
PINNED_CAP = 600  # chars reserved for decision and constraint lines, which are not dropped with the rest
_PIN_MARK = "! "  # line prefix for a decision or constraint; "- " for everything else
_DECISION_RE = re.compile(
    r"\b(decid\w*|decision|chose|choose|agreed|must|never|do not|don'?t|constraint|requirement|instead of|"
    r"quyết định|phải|không được)\b",
    re.IGNORECASE,
)


def _fold_with_ollama(prev: str, aged, local_model: str, timeout: float) -> str:
    snippets = "\n\n".join(
        f"User: {t.prompt.strip()[:200]}\nAgent ({t.agent}, {t.verdict}): {plain_reply(t.response)[:200]}"
        for t in aged
    )
    prompt = (
        "Update this running summary of a coding chat with the new turns.\n"
        "Facts only: goal, decisions, files changed, open items. Drop apologies and dead ends. "
        "Max 120 words. No preamble.\n\n"
        f"Current summary:\n{prev or '(none)'}\n\nNew turns:\n{snippets}"
    )
    try:
        proc = subprocess.run(
            ["ollama", "run", local_model, prompt],
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout, check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    out = proc.stdout.strip()
    return out if proc.returncode == 0 and len(out) >= 20 else ""


def fold_turns(prev: str, aged, local_model: str | None = None, timeout: float = 25.0) -> str:
    """New summary text covering `prev` plus the `aged` turns. Never raises."""
    if not aged:
        return prev
    if local_model and shutil.which("ollama"):
        out = _fold_with_ollama(prev, aged, local_model, timeout)
        if out:
            return out[:SUMMARY_CAP]
    return _merge_lines(prev, aged)


def _merge_lines(prev: str, aged) -> str:
    """Append one line per aged turn. Decision and constraint lines are pinned: they sit in their own budget and only
    the oldest of them drops once that budget is full. Everything else drops oldest first, as before."""
    lines = [x for x in (prev or "").splitlines() if x.strip()]
    for t in aged:
        if not t.prompt.strip():
            continue
        first = collapse(t.prompt).strip().splitlines()[0][:120]
        mark = _PIN_MARK if _DECISION_RE.search(first) else "- "
        lines.append(f"{mark}{first} [{t.verdict}]")
    pinned = [x for x in lines if x.startswith(_PIN_MARK)]
    other = [x for x in lines if not x.startswith(_PIN_MARK)]
    while pinned and sum(len(x) + 1 for x in pinned) > PINNED_CAP:
        pinned.pop(0)
    budget = SUMMARY_CAP - sum(len(x) + 1 for x in pinned)
    kept: list[str] = []
    used = 0
    for x in reversed(other):
        if used + len(x) + 1 > budget:
            break
        kept.append(x)
        used += len(x) + 1
    kept.reverse()
    return "\n".join(pinned + kept)
