"""The prompt a chat turn sends: earlier turns or missed turns, the session mode, and the reply style."""
from __future__ import annotations

import os

from rat_core.store import SessionTurn

# Prepended to every agent prompt. Override with WAKEUP_REPLY_STYLE (set it to "" to disable).
DEFAULT_REPLY_STYLE = (
    "Lead with the answer or outcome in 1-2 sentences. Then at most 5 short bullets. "
    "No preamble, no recap of every step. Skip narration between tool calls. "
    "Offer details instead of including them, unless asked. "
    "Keep each bullet under 12 words, with no bold title. "
    "When you need the user to decide or approve something, end with one block and ask nothing elsewhere: "
    "<ask> then the question on one line, then 2-4 options as lines '1. ...', mark your pick with a trailing *, "
    "then </ask>."
)

_MODE_PREFIX = {
    "plan": "[MODE: PLAN — Read-only planning mode. Analyze and propose a concrete step-by-step plan. Do NOT modify files.]",
    "ask": "[MODE: ASK — Read-only Q&A mode. Answer concisely with file references. Do NOT modify files.]",
    "architect": "[MODE: ARCHITECT — Read-only architecture mode. Focus on system design, interfaces, and trade-offs. "
                 "Switch to build mode when ready to edit.]",
}


def build_contextual_prompt(
    user_prompt: str,
    recent_turns: list[SessionTurn],
    max_chars: int = 2400,
    state_block: str = "",
) -> str:
    """For a lane with no conversation of its own: the session state and the last few turns, then the request."""
    prefix_parts: list[str] = []
    if state_block.strip():
        prefix_parts.append(state_block.strip())

    if recent_turns:
        blocks: list[str] = []
        used = 0
        for t in reversed(recent_turns[-5:]):
            resp_snip = t.response.strip()
            if len(resp_snip) > 500:
                resp_snip = resp_snip[:500] + "..."
            chunk = f"User: {t.prompt.strip()}\nAssistant ({t.agent}): {resp_snip}"
            if used + len(chunk) > max_chars and blocks:
                break
            blocks.append(chunk)
            used += len(chunk)
        blocks.reverse()
        prefix_parts.append("Conversation context from earlier turns in this project:\n" + "\n\n".join(blocks))

    if not prefix_parts:
        return user_prompt
    return "\n\n".join(prefix_parts) + f"\n\nCurrent user request:\n{user_prompt}"


def missed_turns_prompt(user_prompt: str, missed: list[SessionTurn]) -> str:
    """For a lane resuming its own conversation: the turns other agents answered since, then the request."""
    if not missed:
        return user_prompt
    blocks: list[str] = []
    used = 0
    for mt in missed[-4:]:
        snip = mt.response.strip()
        if len(snip) > 360:
            snip = snip[:360] + "..."
        chunk = f"User: {mt.prompt.strip()}\nAssistant ({mt.agent}): {snip}"
        if used + len(chunk) > 1600 and blocks:
            break
        blocks.append(chunk)
        used += len(chunk)
    return "[MISSED TURNS FROM OTHER AGENTS]\n" + "\n\n".join(blocks) + f"\n[/MISSED TURNS]\n\nCurrent user request:\n{user_prompt}"


def frame_prompt(prompt: str, mode: str) -> str:
    """Add the read-only mode notice (plan / ask / architect) and the reply style in front."""
    prefix = _MODE_PREFIX.get(mode)
    if prefix:
        prompt = f"{prefix}\n\n{prompt}"
    reply_style = os.environ.get("WAKEUP_REPLY_STYLE", DEFAULT_REPLY_STYLE).strip()
    if reply_style:
        prompt = f"[REPLY STYLE: {reply_style}]\n\n{prompt}"
    return prompt


def edit_prompt_from_plan(task: str, plan: str) -> str:
    """The build prompt for the lane that carries out another lane's plan; the plan goes in whole."""
    return (
        "Carry out this plan. Follow it step by step; if a step is wrong, say so instead of improvising.\n\n"
        f"[TASK]\n{task.strip()}\n[/TASK]\n\n[PLAN]\n{plan.strip()}\n[/PLAN]"
    )


def check_fix_prompt(check) -> str:
    """Sent once when the project check fails after a build turn: the command, its exit and its output."""
    how = "timed out" if check.timed_out else f"exit {check.exit_code}"
    return (
        "The project check failed after your edits. Fix the cause in the code; do not change or skip the check.\n\n"
        f"$ {check.cmd}   ({how})\n{check.tail.strip()}"
    )
