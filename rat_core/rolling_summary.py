"""Fold turns that aged out of the prompt window into one short running summary.

The summary replaces replaying old turns, so a long chat costs a fixed number of tokens.
Uses the local Ollama model when present (free); otherwise appends one line per turn.
"""
from __future__ import annotations

import shutil
import subprocess

from rat_core.ask import plain_reply

RECENT_WINDOW = 5  # turns kept verbatim in the prompt; older ones are folded into the summary
SUMMARY_CAP = 1500  # chars; oldest content drops first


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
    except Exception:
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
    lines = [f"- {t.prompt.strip().splitlines()[0][:120]} [{t.verdict}]" for t in aged if t.prompt.strip()]
    merged = "\n".join(x for x in [prev, *lines] if x)
    if len(merged) > SUMMARY_CAP:
        merged = merged[-SUMMARY_CAP:].split("\n", 1)[-1]  # keep whole lines only
    return merged
