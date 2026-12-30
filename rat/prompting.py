"""The prompt a chat turn sends: earlier turns or missed turns, the session mode, and the reply style."""
from __future__ import annotations

from collections.abc import Sequence
import re

from rat.config import env_first
from rat.log_compressor import compress_tool_output
from rat.pastes import collapse
from rat.prompt_cache import assemble_cache_stable_prompt, deduplicate_history_turns
from rat.store import SessionTurn

ASK_STYLE = (  # the format of the "you decide" box (rat.ask)
    "When you need the user to decide or approve something, end with one block and ask nothing elsewhere: "
    "<ask> then the question on one line, then 2-4 options as lines '1. ...', mark your pick with a trailing *, "
    "then </ask>."
)
# Prepended to every agent prompt. Override with RAT_REPLY_STYLE (or the older WAKEUP_REPLY_STYLE); "" disables it.
DEFAULT_REPLY_STYLE = (
    "Lead with the direct answer or outcome. Keep replies concise and bite-sized — no walls of text, "
    "no filler preamble, and skip narration between tool calls. Include concrete evidence, file paths, "
    "and key trade-offs when reasoning or debugging instead of withholding details. "
    + ASK_STYLE
)

CHECK_FIX_HEAD = "The project check failed after your edits."  # opens every check-fix retry prompt
RULE_FIX_HEAD = "Your edits break rules of this project."
FIX_HEADS = (CHECK_FIX_HEAD, RULE_FIX_HEAD)
_MAX_HITS = 20

_MODE_PREFIX = {
    "plan": "[MODE: PLAN — Read-only planning mode. Analyze and propose a concrete step-by-step plan. Do NOT modify files.]",
    "ask": "[MODE: ASK — Read-only Q&A mode. Answer concisely with file references. Do NOT modify files.]",
    "architect": "[MODE: ARCHITECT — Read-only architecture mode. Focus on system design, interfaces, and trade-offs. "
                 "Switch to build mode when ready to edit.]",
}


HISTORY_PROMPT_CHARS = 1200
NEWEST_HISTORY_ANSWER_CHARS = 2000
OLDER_HISTORY_ANSWER_CHARS = 800
# What a lane that comes back is told about the turns it missed.
MISSED_CHARS = 4000  # one-line turns and full turns together
MISSED_FULL_CHARS = 2800  # the newest turns, given in full
MISSED_NEWEST_CHARS = 1500  # the newest answer
MISSED_ANSWER_CHARS = 500  # the other answers given in full
MISSED_LINES = 20


_DOCUMENT = re.compile(r"\S\.(?:docx?|pptx|xlsx|pdf)(?!\w|\.\w)", re.I)


def look_first_hint(prompt: str) -> str:
    """For a prompt that names a document: documents were handed over that nobody had looked at."""
    if not _DOCUMENT.search(prompt or ""):
        return ""
    return ("[DOCUMENTS: before you say a document is done, render it to an image and look at every page you changed. "
            "If you cannot, say so in the first line of the reply.]")


def _clip_prompt(text: str) -> str:
    """An earlier prompt as history: its start and end. A turn's prompt holds its expanded @file attachments and pasted
    logs, and the newest one went into every later prompt whole, whatever the history budget."""
    t = text.strip()
    if len(t) <= HISTORY_PROMPT_CHARS:
        return t
    half = HISTORY_PROMPT_CHARS // 2
    return f"{t[:half]}\n[... {len(t) - 2 * half} chars of that prompt left out ...]\n{t[-half:]}"


def build_contextual_prompt(
    user_prompt: str,
    recent_turns: list[SessionTurn],
    max_chars: int = 6000,
    state_block: str = "",
    *,
    mode: str = "build",
    radar_block: str = "",
    include_reply_style: bool = False,
    bypass_diet: bool = False,
    earlier_summary: str = "",
    project_instructions: str = "",
) -> str:
    """For a lane with no conversation of its own: cache-stable prefix + session turns, then volatile tail."""
    history_block = ""
    if recent_turns:
        tuples = [(t.agent, t.prompt, t.response) for t in recent_turns]  # the caller picks the window
        if not bypass_diet:
            tuples, _ = deduplicate_history_turns(tuples)
        blocks: list[str] = []
        used = 0
        for agent, t_prompt, t_resp in reversed(tuples):
            cap = OLDER_HISTORY_ANSWER_CHARS if blocks else NEWEST_HISTORY_ANSWER_CHARS
            resp_snip = _ends(t_resp, cap)
            chunk = f"User: {_clip_prompt(t_prompt)}\nAssistant ({agent}): {resp_snip}"
            if used + len(chunk) > max_chars and blocks:
                break
            blocks.append(chunk)
            used += len(chunk)
        blocks.reverse()
        if blocks:
            history_block = "Conversation context from earlier turns in this project:\n" + "\n\n".join(blocks)
    if earlier_summary.strip():
        summary_block = "Earlier in this chat (summary of older turns):\n" + earlier_summary.strip()
        history_block = f"{summary_block}\n\n{history_block}" if history_block else summary_block

    reply_style = (env_first("RAT_REPLY_STYLE", "WAKEUP_REPLY_STYLE", default=DEFAULT_REPLY_STYLE).strip()
                   if include_reply_style else "")
    mode_notice = _MODE_PREFIX.get(mode, "") if include_reply_style else ""
    if (
        not project_instructions.strip()
        and not state_block.strip()
        and not history_block
        and not reply_style
        and not mode_notice
        and not radar_block.strip()
    ):
        return user_prompt

    return assemble_cache_stable_prompt(
        reply_style=reply_style,
        project_instructions=project_instructions,
        state_block=state_block,
        history_block=history_block,
        mode_notice=mode_notice,
        radar_block=radar_block,
        user_prompt=user_prompt,
    )


def _ends(text: str, cap: int) -> str:
    """The start and the end of a long answer: the outcome sits at the top, questions and next steps at the bottom."""
    t = text.strip()
    if len(t) <= cap:
        return t
    tail = cap // 3
    return f"{t[:cap - tail]}\n[... {len(t) - cap} chars left out ...]\n{t[-tail:]}"


def _missed_line(turn: SessionTurn) -> str:
    asked = (collapse(turn.prompt).strip().splitlines() or [""])[0][:100]
    answered = (turn.response.strip().splitlines() or ["(no answer)"])[0][:140]
    return f"- {asked} -> {turn.agent}: {answered} [{turn.verdict}]"


def missed_turns_prompt(user_prompt: str, missed: list[SessionTurn]) -> str:
    """For a lane resuming its own conversation: the turns other agents answered since, then the request.

    The newest turns are given in full, the older ones as one line each. What fits neither way is counted.
    """
    if not missed:
        return user_prompt
    full: list[str] = []
    used = 0
    for mt in reversed(missed[-4:]):  # newest first: when the budget runs out, the oldest are the ones cut to a line
        snip = _ends(mt.response, MISSED_ANSWER_CHARS if full else MISSED_NEWEST_CHARS)
        chunk = f"User: {_clip_prompt(mt.prompt)}\nAssistant ({mt.agent}): {snip}"
        if used + len(chunk) > MISSED_FULL_CHARS and full:
            break
        full.append(chunk)
        used += len(chunk)
    full.reverse()
    lines = [_missed_line(mt) for mt in missed[:len(missed) - len(full)]][-MISSED_LINES:]
    while lines and used + sum(len(x) + 1 for x in lines) > MISSED_CHARS:
        lines.pop(0)
    left_out = len(missed) - len(full) - len(lines)
    if left_out:
        lines.insert(0, f"({left_out} older turns left out)")
    parts = (["\n".join(lines)] if lines else []) + full
    check = next((mt.check_passed for mt in reversed(missed) if mt.check_passed is not None), None)
    if check is not None:
        parts.append(f"Project check after these turns: {'passed' if check else 'FAILED'}")
    return "[MISSED TURNS FROM OTHER AGENTS]\n" + "\n\n".join(parts) + f"\n[/MISSED TURNS]\n\nCurrent user request:\n{user_prompt}"


def frame_prompt(
    prompt: str,
    mode: str,
    *,
    radar_block: str = "",
    project_instructions: str = "",
    include_reply_style: bool = True,
    default_style: str = DEFAULT_REPLY_STYLE,
) -> str:
    """Frame prompt in cache-friendly order: invariant reply style + project instructions FIRST, volatile mode/radar near the tail."""
    reply_style = (env_first("RAT_REPLY_STYLE", "WAKEUP_REPLY_STYLE", default=default_style).strip()
                   if include_reply_style else "")
    mode_notice = _MODE_PREFIX.get(mode, "")
    tail_additions = [p for p in (mode_notice, radar_block.strip()) if p]

    body = prompt
    if project_instructions.strip() and "[PROJECT INSTRUCTIONS" not in body:
        body = f"{project_instructions.strip()}\n\n{body}"

    if tail_additions:
        marker = "\n\nCurrent user request:\n"
        if marker in body:
            head, req = body.rsplit(marker, 1)
            body = f"{head}\n\n" + "\n\n".join(tail_additions) + f"{marker}{req}"
        else:
            body = "\n\n".join(tail_additions) + f"\n\n{body}"

    if reply_style:
        body = f"[REPLY STYLE: {reply_style}]\n\n{body}"
    return body


def edit_prompt_from_plan(task: str, plan: str) -> str:
    """The build prompt for the lane that carries out another lane's plan; the plan goes in whole."""
    return (
        "Carry out this plan. Follow it step by step; if a step is wrong, say so instead of improvising.\n\n"
        f"[TASK]\n{task.strip()}\n[/TASK]\n\n[PLAN]\n{plan.strip()}\n[/PLAN]"
    )


def add_test_prompt() -> str:
    """Sent once when a bug fix passes the check and the old code passes it too."""
    return ("The change passes the project check, but the same check also passes on the old code. "
            "Add one test that fails without your change. Change only test files.")


def rule_fix_prompt(hits: Sequence[str]) -> str:
    """Sent when lines the turn added break rules of the project."""
    more = f"\n… and {len(hits) - _MAX_HITS} more" if len(hits) > _MAX_HITS else ""
    return f"{RULE_FIX_HEAD} Change these lines so they no longer do; do not touch .rat/rules.json.\n\n" \
        + "\n".join(hits[:_MAX_HITS]) + more


def check_fix_prompt(check, *, bypass_diet: bool = False) -> str:
    """Sent once when the project check fails after a build turn: the command, its exit and its compressed output."""
    how = "timed out" if check.timed_out else f"exit {check.exit_code}"
    raw_tail = (check.tail or "").strip()
    if not bypass_diet and raw_tail:
        comp = compress_tool_output(raw_tail, max_lines=65, max_chars=4500, label=f"check `{check.cmd}`")
        if comp.compressed:
            raw_tail = comp.text
    return (
        f"{CHECK_FIX_HEAD} Fix the cause in the code; do not change or skip the check.\n\n"
        f"$ {check.cmd}   ({how})\n{raw_tail}"
    )
