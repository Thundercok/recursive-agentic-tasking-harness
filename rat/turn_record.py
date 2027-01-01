"""After a turn is verified: write it to the session (turn, rolling summary, state ledger)."""
from __future__ import annotations

import shutil
import threading
from pathlib import Path

from rat import repo_memory, subchat
from rat.ledger import extract_diff_events, extract_ollama_events
from rat.model_ladder import parse_escalate
from rat.outcomes import TurnOutcome, denied_dicts
from rat.rolling_summary import fold_turns
from rat.skills import extract_stream_tool_trace, record_verified_skill
from rat.store import SessionTurn, WorkspaceStore
from rat.vitals import is_correction


def refresh_rolling_summary(store: WorkspaceStore, local_model: str | None, workdir: Path, chat_id: str) -> None:
    """Fold turns that left the prompt window into the summary, in the background."""
    turns = store.load_turns(workdir, chat_id=chat_id)
    aged_end = len(turns) - subchat.profile_for(store, workdir, chat_id).recent_window
    covered, prev = store.get_rolling_summary(workdir, chat_id=chat_id)
    if covered > aged_end or aged_end <= covered:
        return
    aged = turns[covered:aged_end]

    def _run() -> None:
        text = fold_turns(prev, aged, local_model=local_model)
        store.set_rolling_summary(workdir, chat_id, aged_end, text)

    threading.Thread(target=_run, daemon=True).start()


def record_turn(
    store: WorkspaceStore,
    local_model: str | None,
    workdir: Path,
    chat_id: str,
    prompt: str,
    outcome: TurnOutcome,
    breakdown: dict[str, int],
    *,
    cancelled: bool,
    extract_state: bool,
    request: str = "",
    fresh_thread: bool = False,
) -> int:
    """Append the turn, refresh the rolling summary and update the ledger. Returns the number of diff events added.

    A cancelled turn is kept only when it left edits, so /undo can find them; nothing else is written for it.
    `request` is what the turn was about when `prompt` does not say it (a go-on order): what is learned rests on it.
    """
    request = request or prompt
    if cancelled:
        if outcome.result.diff.strip():
            store.append_turn(
                workdir,
                SessionTurn.make(
                    agent=outcome.result.agent_name,
                    prompt=prompt,
                    response=outcome.response_text or "(cancelled)",
                    verdict="cancelled",
                    diff=outcome.result.diff,
                    turn_diff=outcome.turn_diff,
                    tokens=outcome.result.tokens,
                    context_tokens=outcome.result.context_tokens,
                    denied=denied_dicts(outcome),
                    breakdown=breakdown,
                    raw_path=str(outcome.raw_path),
                    model=outcome.model or "",
                    fresh_thread=fresh_thread,
                ),
                chat_id=chat_id,
            )
        return 0

    store.append_turn(
        workdir,
        SessionTurn.make(
            agent=outcome.result.agent_name,
            prompt=prompt,
            response=outcome.response_text,
            verdict=outcome.verdict.status,
            diff=outcome.result.diff,
            turn_diff=outcome.turn_diff,
            tokens=outcome.result.tokens,
            cache_read_tokens=(
                outcome.result.cache_read_tokens
                if (outcome.result.cache_read_tokens > 0 or outcome.result.uncached_tokens is not None)
                else None
            ),
            context_tokens=outcome.result.context_tokens,
            unsupported_claims=outcome.verdict.unsupported_claims,
            denied=denied_dicts(outcome),
            breakdown=breakdown,
            check_passed=outcome.check.passed if outcome.check is not None else None,
            raw_path=str(outcome.raw_path),
            model=outcome.model or "",
            capped=outcome.result.stopped_reason == "turn_cap",
            fresh_thread=fresh_thread,
        ),
        chat_id=chat_id,
    )
    # Not set_active_chat here: a turn finishing in the background must not pull the user to its chat.
    refresh_rolling_summary(store, local_model, workdir, chat_id)
    try:
        from rat.agents import after_turn

        after_turn(store, workdir, chat_id)
    except Exception:
        from rat.log import warn

        warn("agents: memory of %s not updated", chat_id)

    # Deterministic SLSC ledger update (diff files always immediate; Ollama extraction optional & non-blocking)
    turn_num = len(store.load_turns(workdir, chat_id=chat_id))
    diff_evs = extract_diff_events(outcome.result.diff or "", turn=turn_num)
    if diff_evs:
        store.append_ledger_events(workdir, diff_evs, chat_id=chat_id)

    gave_back = parse_escalate(outcome.response_text) is not None  # the task went on to a stronger model, undone
    if not gave_back and outcome.result.exit_code == 0 and outcome.verdict.status in ("verified", "low") and is_correction(request):
        repo_memory.maybe_record_lesson(
            workdir, store.cfg.state_dir, request,
            outcome.turn_diff if outcome.turn_diff is not None else (outcome.result.diff or ""),
        )
    if outcome.verdict.status == "verified" and not gave_back and not is_correction(request):
        # rat's own untracked-file audit rides in tool_trace too; it is not one of the agent's tool calls and
        # must not hide the stream trace a Claude turn's skill is learned from.
        trace = [
            e for e in (getattr(outcome.result, "tool_trace", None) or [])
            if not (isinstance(e, dict) and e.get("tool") == "rat_audit")
        ] or extract_stream_tool_trace(getattr(outcome.result, "stdout", "") or "")
        if trace:
            record_verified_skill(
                workdir,
                request,
                trace,
                verdict=outcome.verdict.status,
                agent=outcome.result.agent_version or outcome.result.agent_name,
            )
    if extract_state and outcome.result.exit_code == 0 and not gave_back and shutil.which("ollama"):
        def _bg_extract() -> None:
            evs = extract_ollama_events(request, outcome.response_text, turn=turn_num, local_model=local_model)
            if evs:
                store.append_ledger_events(workdir, evs, chat_id=chat_id)

        threading.Thread(target=_bg_extract, daemon=True).start()
    return len(diff_evs)
