"""Keep a heavy chat usable: /trim in place, or /handoff a distilled summary into a fresh chat (0 cloud quota)."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from typing import TYPE_CHECKING

from rat.health import _since_reset
from rat.log import warn
from rat.pastes import collapse
from rat.ask import plain_reply
from rat.ledger import DIFF_FILE_RE, StateEvent, render_state_block, replay_ledger
from rat.outcomes import HandoffOutcome
from rat.store import SessionTurn, WakeupState, project_slug
from rat.vitals import estimate_tokens

if TYPE_CHECKING:
    from rat.engine import WakeupEngine


def _context_size(engine: WakeupEngine, turns: list[SessionTurn]) -> int:
    """Tokens the chat's context holds now: the last reported size, else the reset summary plus the text since."""
    live = _since_reset(turns)
    reset_t = int(turns[-len(live) - 1].tokens or 0) if len(live) < len(turns) else 0
    text_t = sum(estimate_tokens(t.prompt) + estimate_tokens(t.response) for t in live)
    return max(engine.assess_chat_health(turns).last_tokens, reset_t + text_t)


def _goal(turns: list[SessionTurn]) -> str:
    """The chat's goal: the first real request. A chat that began with /handoff or /trim keeps the goal its
    summary carried, instead of "[State Handoff from previous chat]"."""
    for t in turns:
        if t.agent in ("handoff", "trim"):
            carried = next((ln[5:].strip() for ln in t.response.splitlines() if ln.startswith("Goal:")), "")
            if carried and carried != "(none)":
                return carried[:140]
            continue
        lines = collapse(t.prompt).strip().splitlines()
        if lines:
            return lines[0][:140]
    return "(none)"


def trim_chat(engine: WakeupEngine, project_dir: Path, chat_id: str, state: WakeupState) -> tuple[int, int]:
    """Drop hidden upstream tool sludge in-place while keeping the exact same chat_id.

    Returns (tokens before, tokens after). When trimming would not make the chat smaller (a small chat, or nothing
    new since the last /trim or /handoff) nothing is done, the agent's session is kept, and both numbers are equal."""
    proj = project_dir.resolve()
    turns = engine.store.load_turns(proj, chat_id=chat_id)
    live = _since_reset(turns)
    if not live:  # an empty chat, or nothing new since the last /trim or /handoff: nothing to drop
        size = int(turns[-1].tokens or 0) if turns else 0
        return size, size
    tokens_before = _context_size(engine, turns)
    st_led = engine.store.get_session_state(proj, chat_id=chat_id)
    summary_block = render_state_block(st_led, proj.name) or f"Trimmed {len(turns)} turns in {proj.name}."
    est_after = max(400, estimate_tokens(summary_block))
    if est_after >= tokens_before:  # the summary would be as big as the chat: keep the chat and its warm session
        return tokens_before, tokens_before
    skey = f"{project_slug(proj)}:{chat_id}"
    engine.warm_pool.close_session(skey)
    engine.store.clear_conversation_ids_for_chat(proj, state, chat_id=chat_id)
    engine.store.append_turn(
        proj,
        SessionTurn.make(
            agent="trim",
            prompt="[TRIMMED: dropped hidden tool sludge in-place]",
            response=summary_block,
            verdict="verified",
            tokens=est_after,
        ),
        chat_id=chat_id,
    )
    saved = max(0, tokens_before - est_after)
    if saved > 0:
        engine.store.record_diet_savings(state, "handoff_saved_tokens", saved)
    return tokens_before, est_after


def run_handoff(
    engine: WakeupEngine,
    project_dir: Path,
    old_chat_id: str,
    state: WakeupState,
    use_ollama: bool = True,
    timeout: float = 25.0,
) -> HandoffOutcome:
    """Distill the chat (local model when available, else a plain summary) and the ledger into a fresh chat."""
    turns = engine.store.load_turns(project_dir, chat_id=old_chat_id)
    if not turns:
        raise ValueError("This chat has no turns yet: there is nothing to hand off.")
    tokens_before = _context_size(engine, turns)

    files: list[str] = []
    seen_f: set[str] = set()
    for t in turns:
        for m in DIFF_FILE_RE.finditer(t.diff or ""):
            p = m.group(1).strip()
            if p and p != "/dev/null" and p not in seen_f:
                seen_f.add(p)
                files.append(p)

    used_ollama = False
    summary = ""
    if turns and use_ollama and shutil.which("ollama"):
        snippets = [
            f"[{i}] User: {t.prompt.strip()[:220]}\nAgent ({t.agent}, {t.verdict}): {plain_reply(t.response)[:260]}"
            for i, t in enumerate(turns[-10:], 1)
        ]
        prompt = (
            "Distill this coding session into a CLEAN, FACTUAL handoff for a fresh chat.\n"
            "STRICT RULES:\n"
            "- DROP failed attempts, apologies, dead ends, and user corrections.\n"
            "- Keep ONLY 4 short bullet lines: Goal, Confirmed State, Files, Next Step.\n"
            "- Max 120 words total. No preamble.\n\n"
            f"Project: {project_dir.name}\n"
            f"Diff files: {', '.join(files[:8]) if files else 'none'}\n\n"
            + "\n\n".join(snippets)
        )
        try:
            proc = subprocess.run(
                ["ollama", "run", engine.cfg.local_model, prompt],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=timeout,
                check=False,
            )
            if proc.returncode == 0 and len(proc.stdout.strip()) >= 20:
                summary = proc.stdout.strip()
                used_ollama = True
        except Exception:
            warn("handoff: ollama summary failed, using fallback summary")

    if not summary:
        goal = _goal(turns)
        # "low" without a claim to doubt is a change that no check looked at
        verified = [t for t in turns if t.response.strip() and
                    (t.verdict == "verified" or t.verdict == "low" and not t.unsupported_claims)]
        last_good = plain_reply(verified[-1].response).splitlines()[0][:180] if verified else "(none)"
        summary = (
            f"Project: {project_dir.name}\n"
            f"Goal: {goal}\n"
            f"State: {last_good}\n"
            f"Files: {', '.join(files[:8]) if files else '(none)'}"
        )

    old_events = engine.store.load_ledger(project_dir, chat_id=old_chat_id)
    for fp in files:
        if not any(e.type == "file_touched" and e.key == fp for e in old_events):
            old_events.append(StateEvent(turn=len(turns), type="file_touched", key=fp, value=fp, source="handoff"))
    replayed_state = replay_ledger(old_events)
    ledger_block = render_state_block(replayed_state, project_dir.name)
    if ledger_block:
        summary = f"{ledger_block}\n\n{summary}" if summary else ledger_block

    tokens_after = estimate_tokens(summary)
    old_title = engine.store.get_chat_title(project_dir, old_chat_id)
    new_cid = engine.store.create_chat(project_dir, state, title=f"handoff: {old_title.removeprefix('handoff: ')}"[:60])
    if old_events:
        engine.store.append_ledger_events(project_dir, old_events, chat_id=new_cid)
    engine.store.append_turn(
        project_dir,
        SessionTurn.make(
            agent="handoff",
            prompt="[State Handoff from previous chat]",
            response=summary,
            verdict="verified",
            tokens=tokens_after,
        ),
        chat_id=new_cid,
    )
    return HandoffOutcome(new_cid, summary, tokens_before, tokens_after, used_ollama, len(old_events))
