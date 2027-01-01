"""What one turn sends, and how its conversation thread is settled afterwards.

Before the run: `prepare_turn_context` decides whether to rotate a bloated upstream thread, then builds the prompt
(missed turns for a resumed thread, history for a fresh one, plus state, radar and framing).
After the run: `settle_conversation` stores or clears the conversation id; `record_diet_events` books the savings.
Everything takes the store explicitly, so none of it needs the engine.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from pathlib import Path

from rat.config import env_first
from rat import chat_name, coupling, github_ctx, model_ladder, repo_memory, subchat
from rat.adapters import adapter_class
from rat.context_controller import (
    ContextDecision,
    ContextInputs,
    assess_topic_shift,
    build_working_set_seed,
    decide_context,
    idle_seconds_for_lane,
)
from rat.health import ChatHealth, thread_cache_known
from rat.lanes import canonical
from rat.ledger import render_state_block
from rat.log_compressor import estimate_tokens
from rat.outcomes import RouteDecision, TurnOutcome
from rat.prompt_cache import (
    deduplicate_history_turns,
    filter_unchanged_resumed_context,
    get_seen_radar_targets,
    load_global_instructions,
    load_project_instructions,
    record_radar_targets,
    record_resumed_context,
)
from rat.prompting import (
    ASK_STYLE,
    DEFAULT_REPLY_STYLE,
    build_contextual_prompt,
    frame_prompt,
    look_first_hint,
    missed_turns_prompt,
)
from rat.skills import format_skills_block, match_skills, skills_path_for
from rat.store import SessionTurn, WakeupState, WorkspaceStore
from rat.token_diet import build_repo_radar
from rat.turn_budget import FailStreaks, stopped_by_rat, turn_failed
from rat.warm_pool import WarmProcessPool

def _with_agent_identity(store, workdir, chat_id: str, prompt: str, proj_instructions: str, lean: bool) -> str:
    if lean:
        return proj_instructions
    from rat.agents import turn_block

    ident = turn_block(store, workdir, chat_id, prompt)
    if not ident:
        return proj_instructions
    return f"{proj_instructions.strip()}\n\n{ident}" if proj_instructions.strip() else ident


RESET_ACTIONS = ("cold_reset", "surgical_reset")
_REPLY_RULES_RE = re.compile(r"^#+ .*How to Write Replies", re.M)
STEERING_CHARS = 48  # a shorter message on a resumed thread ("ok", "1", "fix that") steers it: no repo scan


def lane_is_stateful(agent: str) -> bool:
    """Does this lane resume a conversation across turns? Asked of the adapter, so aliases (orch, antigravity) agree."""
    try:
        return adapter_class(agent).stateful
    except ValueError:
        return False


def _default_style(agent: str) -> str:
    """The reply style to send `agent` first. The Claude lane already sends the person's CLAUDE.md with every run
    (`_settings_args`), so when that has its own reply rules only the <ask> format is left to say."""
    if agent not in ("claude", "claude_code") or os.environ.get("RAT_CLAUDE_USER") == "1":
        return DEFAULT_REPLY_STYLE
    home = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude").expanduser()
    try:
        rules = (home / "CLAUDE.md").read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return DEFAULT_REPLY_STYLE
    return ASK_STYLE if _REPLY_RULES_RE.search(rules) else DEFAULT_REPLY_STYLE


def prompt_breakdown(user_request: str, context_prompt: str, radar_block: str, final_prompt: str) -> dict[str, int]:
    """Estimated tokens per part of the prompt sent this turn. Estimates only (len/4), not provider counts."""
    user_t = estimate_tokens(user_request)
    radar_t = estimate_tokens(radar_block) if radar_block else 0
    context_t = max(0, estimate_tokens(context_prompt) - user_t - radar_t)
    total_t = estimate_tokens(final_prompt)
    return {
        "user_request": user_t,
        "context_history_state": context_t,
        "radar": radar_t,
        "framing_style_mode": max(0, total_t - estimate_tokens(context_prompt)),
        "total": total_t,
    }


def sticky_lane(store: WorkspaceStore, workdir: Path, state: WakeupState, chat_id: str,
                recent_turns: list[SessionTurn], pinned_agent: str | None) -> str | None:
    """The lane still holding this chat's upstream conversation, so routing can keep it. None when pinned or nothing to keep."""
    if pinned_agent or not recent_turns:
        return None
    last_lane = canonical(recent_turns[-1].agent or "")
    if (
        last_lane not in ("ollama", "handoff")
        and lane_is_stateful(last_lane)
        and store.get_conversation_id(workdir, last_lane, state, chat_id=chat_id)
    ):
        return last_lane
    return None


@dataclass
class TurnContext:
    """The prompt for one turn plus what the engine needs afterwards to settle the thread and book savings."""
    agent: str
    is_stateful: bool
    conv_id: str | None
    base_ctx: int  # context tokens the agent starts the turn with (0 after a rotation)
    rotated_from: int  # tokens of the thread that was rotated away, 0 if none
    ctx_decision: ContextDecision | None
    ledger_state_block: str  # session + parent notes, before any working-set seed
    state_block: str  # ledger_state_block plus a working-set seed after a rotation
    proj_instructions: str
    eff_bypass: bool
    resumed_thread: bool
    resumed_saved: int
    dedup_history_saved: int
    context_prompt: str  # history/state/request, before framing
    full_prompt: str  # what the agent receives
    radar_block: str
    radar_saved: int
    radar_labels: list[str]
    r_hits: list
    breakdown: dict[str, int] = field(default_factory=dict)

    @property
    def rotation_saved_tokens(self) -> int:
        d = self.ctx_decision
        return max(0, d.net_saving) if d is not None and d.action in RESET_ACTIONS else 0


def prepare_turn_context(
    store: WorkspaceStore,
    warm_pool: WarmProcessPool,
    workdir: Path,
    chat_id: str,
    state: WakeupState,
    chat_key: str,
    prompt: str,
    mode: str,
    decision: RouteDecision,
    all_turns: list[SessionTurn],
    recent_turns: list[SessionTurn],
    profile,
    chat_health: ChatHealth,
    *,
    lean: bool,
    eff_bypass: bool,
    ladder_plan,
    role: str,
    model: str = "",
    topic: str = "",
) -> TurnContext:
    """`topic` stands for the prompt when RAT wrote it: its own words must not read as a new topic."""
    agent = decision.agent
    is_stateful = lane_is_stateful(agent)
    conv_id = store.get_conversation_id(workdir, agent, state, chat_id=chat_id) if is_stateful else None
    base_ctx = chat_health.last_tokens
    session_state = store.get_session_state(workdir, chat_id=chat_id)
    ledger_state_block = render_state_block(session_state, workdir.name)
    parent_id = subchat.notes_from(store, workdir, chat_id)
    if parent_id:
        # A subchat sees its parent's project notes, never the parent's conversation.
        parent_state = store.get_session_state(workdir, chat_id=parent_id)
        if not parent_state.is_empty():
            parent_block = render_state_block(parent_state, workdir.name)
            ledger_state_block = f"{parent_block}\n\n{ledger_state_block}" if not session_state.is_empty() else parent_block
    state_block = ledger_state_block
    rotated_from = 0
    ctx_decision: ContextDecision | None = None
    shifted = False
    if conv_id and not lean and is_stateful:
        shifted = assess_topic_shift(topic or prompt, recent_turns).shifted
        active_files = tuple(session_state.files[-5:])
        _, earlier_preview = store.get_rolling_summary(workdir, chat_id=chat_id)
        hist_est = min(
            profile.history_chars // 4,
            sum(estimate_tokens(t.prompt) + min(125, estimate_tokens(t.response)) for t in recent_turns),
        )
        ws_est = min(2000, 400 * len(active_files)) if active_files else 0
        seed_est = max(500, estimate_tokens(ledger_state_block) + estimate_tokens(earlier_preview) + hist_est + ws_est)
        ctx_decision = decide_context(
            ContextInputs(
                lane=agent,
                mode=mode,
                task_tier=decision.task_tier or "routine",
                context_tokens=base_ctx,
                seed_tokens=seed_est,
                idle_seconds=idle_seconds_for_lane(all_turns, agent),
                health=chat_health,
                topic_shift=shifted,
                active_files=active_files,
                hard_cap=profile.rotate_tokens,
                cache_known=thread_cache_known(all_turns, agent),
                has_working_set=bool(active_files),
                model=model,
            )
        )
        if ctx_decision.action in RESET_ACTIONS:
            # Start a fresh upstream thread; the else-branch below rebuilds context from compact summary + ledger.
            store.clear_conversation_id(workdir, agent, state, chat_id=chat_id)
            warm_pool.close_session(chat_key)
            conv_id = None
            rotated_from = base_ctx
            base_ctx = 0
            ws_digest = build_working_set_seed(workdir, active_files, prompt=prompt)
            if ws_digest:
                state_block = f"{state_block.strip()}\n\n{ws_digest}" if state_block.strip() else ws_digest
    proj_instructions = "" if lean else repo_memory.augment_project_instructions(
        "\n\n".join(filter(None, (load_global_instructions(), load_project_instructions(workdir)))),
        workdir, store.cfg.state_dir,
    )
    proj_instructions = _with_agent_identity(store, workdir, chat_id, prompt, proj_instructions, lean)
    if not lean and mode == "build":
        from rat import across, jobs
        # How to hand off a long command and parts of the job; empty outside a chat turn.
        hint = "\n\n".join(filter(None, (jobs.prompt_hint(), across.prompt_hint(store, workdir, chat_id))))
        if hint:
            proj_instructions = f"{proj_instructions.strip()}\n\n{hint}" if proj_instructions.strip() else hint
    dedup_history_saved = 0
    resumed_thread = bool(conv_id and not eff_bypass and not lean)
    resumed_saved = 0
    default_style = _default_style(agent)
    eff_state_block = state_block
    eff_proj_instructions = proj_instructions
    if resumed_thread and conv_id:
        eff_state_block, eff_proj_instructions, resumed_saved = filter_unchanged_resumed_context(
            f"{chat_key}:{agent}:{conv_id}",
            state_block=state_block,
            project_instructions=proj_instructions,
            state_dir=store.cfg.state_dir,
        )
        style_txt = env_first("RAT_REPLY_STYLE", "WAKEUP_REPLY_STYLE", default=default_style).strip()
        if style_txt:
            resumed_saved += estimate_tokens(f"[REPLY STYLE: {style_txt}]")
    if lean:
        # Check-fix retry: the prompt already carries the check output and diff; skip history and state.
        full_prompt = prompt
    elif conv_id:
        synced_n = store.get_synced_turn_count(workdir, agent, state, chat_id=chat_id)
        missed_turns = all_turns[synced_n:]
        full_prompt = missed_turns_prompt(prompt, missed_turns)
        if eff_state_block.strip():
            if missed_turns:
                full_prompt = f"{eff_state_block.strip()}\n\n{full_prompt}"
            else:
                full_prompt = f"{eff_state_block.strip()}\n\nCurrent user request:\n{prompt}"
    else:
        if not eff_bypass and recent_turns:
            _, dedup_history_saved = deduplicate_history_turns(
                [(t.agent, t.prompt, t.response) for t in recent_turns]
            )
        covered, earlier = store.get_rolling_summary(workdir, chat_id=chat_id)
        if covered > len(all_turns) - len(recent_turns):
            earlier = ""  # stale (turns were popped or trimmed): ignore
        full_prompt = build_contextual_prompt(
            prompt,
            recent_turns,
            state_block=state_block,
            bypass_diet=eff_bypass,
            earlier_summary=earlier,
            max_chars=profile.history_chars,
        )

    radar_block = ""
    radar_saved = 0
    radar_labels: list[str] = []
    r_hits: list = []
    if (
        not eff_bypass
        and getattr(state, "assist_mode", True)
        and not lean
        and env_first("RAT_NO_ASSIST", "WAKEUP_NO_ASSIST") != "1"
        and agent != "ollama"
        and not (resumed_thread and len(prompt.strip()) < STEERING_CHARS and not shifted)
    ):
        seen_radar = (
            get_seen_radar_targets(f"{chat_key}:{agent}:{conv_id}", state_dir=store.cfg.state_dir) if conv_id else None
        )
        radar_block, r_hits, radar_saved = build_repo_radar(prompt, workdir, recent_turns, seen_targets=seen_radar)
        radar_labels = [f"{h.rel_path}#{h.symbol}" if h.symbol else h.rel_path for h in r_hits[:2]]

    if not lean and agent != "ollama":
        try:
            gh_block = github_ctx.turn_block(workdir, prompt)
        except Exception as exc:
            from rat.log import warn
            warn("rat.turn_context: %s", exc, once="rat.turn_context:292")
            gh_block = ""
        if gh_block:
            radar_block = f"{radar_block.strip()}\n\n{gh_block}".strip()

    if not eff_bypass and os.environ.get("RAT_NO_SKILLS") != "1":
        try:
            skills_block = format_skills_block(match_skills(prompt, skills_path_for(workdir)))
        except Exception as exc:
            from rat.log import warn
            warn("rat.turn_context: %s", exc, once="rat.turn_context:300")
            skills_block = ""
        if skills_block:
            radar_block = f"{radar_block.strip()}\n\n{skills_block}".strip()

    other_chat = ""
    if not lean and getattr(state, "assist_mode", True) and env_first("RAT_NO_ASSIST", "WAKEUP_NO_ASSIST") != "1":
        told = get_seen_radar_targets(f"{chat_key}:{agent}:{conv_id}", state_dir=store.cfg.state_dir) if conv_id else ()
        mine = [*session_state.files[-8:], *(h.rel_path for h in r_hits)]
        try:
            other_chat, news = coupling.note_for_turn(store, workdir, chat_id, topic or prompt, mine, told)
        except Exception:  # a bonus as well
            warn("turn context: no note about other chats")
            other_chat, news = "", []
        if other_chat:
            radar_block = f"{radar_block.strip()}\n\n{other_chat}".strip()
            r_hits = [*r_hits, *news]  # remembered with the radar targets, so the thread is told once

    context_prompt = full_prompt
    ask_name = role == "primary" and not lean and agent != "ollama"
    full_prompt = frame_prompt(
        full_prompt, mode,
        radar_block=chat_name.add_hint(radar_block, store.saved_title(workdir, chat_id), all_turns, prompt) if ask_name else radar_block,
        project_instructions=eff_proj_instructions,
        include_reply_style=not resumed_thread,
        default_style=default_style,
    )
    full_prompt = "\n\n".join(filter(None, (full_prompt, _closing_words(store, workdir, prompt, mode, role, lean, ladder_plan))))
    return TurnContext(
        agent=agent, is_stateful=is_stateful, conv_id=conv_id, base_ctx=base_ctx, rotated_from=rotated_from,
        ctx_decision=ctx_decision, ledger_state_block=ledger_state_block, state_block=state_block,
        proj_instructions=proj_instructions, eff_bypass=eff_bypass, resumed_thread=resumed_thread,
        resumed_saved=resumed_saved, dedup_history_saved=dedup_history_saved, context_prompt=context_prompt,
        full_prompt=full_prompt, radar_block=radar_block, radar_saved=radar_saved, radar_labels=radar_labels,
        r_hits=r_hits, breakdown={
            **prompt_breakdown(prompt, context_prompt, radar_block, full_prompt),
            **({"other_chat": estimate_tokens(other_chat)} if other_chat else {}),  # part of "radar": marks the turns told
        },
    )


def _closing_words(store: WorkspaceStore, workdir: Path, prompt: str, mode: str, role: str, lean: bool, ladder_plan) -> str:
    """What stands after the request in every turn, also of a thread that was told its instructions long ago."""
    from rat import across

    words = [across.reminder(store, workdir), look_first_hint(prompt)] if mode == "build" and not lean else []
    if ladder_plan is not None and role == "primary" and ladder_plan.rung < ladder_plan.ceiling:
        words.append(model_ladder.escalate_instruction())
    return "\n\n".join(filter(None, words))


_LOST_SESSION_RE = re.compile(r"no conversation found with session id", re.I)


def _session_lost(result) -> bool:
    """The CLI could not resume the stored thread (deleted, expired, or from another machine)."""
    return bool(_LOST_SESSION_RE.search(result.stderr or ""))


def settle_conversation(
    store: WorkspaceStore,
    workdir: Path,
    state: WakeupState,
    chat_id: str,
    chat_key: str,
    agent: str,
    outcome: TurnOutcome,
    *,
    conv_id: str | None,
    cancelled: bool,
    lean: bool,
    fail_streaks: FailStreaks,
    ledger_state_block: str,
    proj_instructions: str,
    r_hits: list,
    on_reset=None,
    role: str = "primary",
) -> str | None:
    """Store or clear the lane's conversation id after a turn; the conversation id the next turn resumes, or None.

    `agent` is the lane that answered (it may have escalated). The third failure in a row on a lane, or a lost
    session, clears the id so the next turn starts a fresh thread. A cap stop keeps it: the continue resumes it.
    `on_reset(reason)` is told why (fail_streak or lost_session).
    """
    stateful = lane_is_stateful(agent)
    if outcome.result.conversation_id and outcome.result.conversation_id != "__NEW__" and stateful:
        store.set_conversation_id(workdir, agent, outcome.result.conversation_id, state, chat_id=chat_id)
    reset, reason = False, ""  # a cap stop keeps the thread: the auto-continue round resumes it
    if not cancelled and stateful:
        failed = turn_failed(outcome.result.exit_code, outcome.verdict.status, outcome.result.stopped_reason)
        # A cap or loop-guard stop is neither a failure nor a success: leave the streak as it was.
        # One user turn is at most one failure: its retries (escalation, check_fix, check_escalation) share the
        # primary turn's failure, so a failed retry adds nothing; a retry that succeeds still clears the streak.
        if not stopped_by_rat(outcome.result.stopped_reason) and not (role != "primary" and failed):
            if fail_streaks.note(f"{chat_key}:{agent}", failed):
                reset, reason = True, "fail_streak"  # retries on a long failing thread re-read it every time; start clean instead
    if not reset and not cancelled and stateful and outcome.result.exit_code != 0 and _session_lost(outcome.result):
        reset, reason = True, "lost_session"  # resuming it again fails the same way, so start a fresh thread now
    if reset and on_reset is not None:
        on_reset(reason)
    if reset:  # a repeatedly failing or lost thread: the next turn starts fresh
        store.clear_conversation_id(workdir, agent, state, chat_id=chat_id)
    eff_conv_id = None if reset else (outcome.result.conversation_id or conv_id)
    # A failed run may never have reached the thread, so its blocks are sent again next time.
    delivered = outcome.result.exit_code == 0 or stopped_by_rat(outcome.result.stopped_reason)
    if not cancelled and not lean and eff_conv_id and stateful and delivered:
        key = f"{chat_key}:{agent}:{eff_conv_id}"
        sd = store.cfg.state_dir
        record_resumed_context(key, state_block=ledger_state_block, project_instructions=proj_instructions, state_dir=sd)
        if r_hits:
            record_radar_targets(key, r_hits, state_dir=sd)
    return eff_conv_id


def record_diet_events(store: WorkspaceStore, state: WakeupState, ctx: TurnContext, *, lean_mode_on: bool) -> None:
    """Book what this turn's context choices saved (rotation, resume dedup, lean thread, radar, history dedup)."""
    d = ctx.ctx_decision
    if d is not None and d.action in RESET_ACTIONS and d.net_saving > 0:
        store.record_diet_event(
            state, category="handoff_saved_tokens", strategy="context_reset", label=d.action,
            original_tokens=d.keep_cost, compressed_tokens=d.reset_cost, saved_tokens=d.net_saving, preview_note=d.reason,
        )
    if ctx.resumed_saved > 0:
        store.record_diet_event(
            state, category="dedup_saved_tokens", strategy="resume_dedup", label="resumed thread framing/state",
            original_tokens=ctx.resumed_saved, compressed_tokens=0, saved_tokens=ctx.resumed_saved,
            preview_note="omitted redundant reply style and unchanged instructions/state",
        )
    if not ctx.eff_bypass and lean_mode_on and not ctx.conv_id and ctx.is_stateful:
        store.record_diet_savings(state, "lean_saved_tokens", 12_000)
    if ctx.radar_saved > 0:
        store.record_diet_event(
            state, category="radar_saved_tokens", strategy="code_slice", label=", ".join(ctx.radar_labels) or "repo radar",
            original_tokens=ctx.radar_saved + 80, compressed_tokens=80, saved_tokens=ctx.radar_saved,
            preview_note="local multi-lang radar map avoided broad search",
        )
    if ctx.dedup_history_saved > 0:
        store.record_diet_event(
            state, category="dedup_saved_tokens", strategy="cache_dedup", label="session turn history",
            original_tokens=ctx.dedup_history_saved + 60, compressed_tokens=60, saved_tokens=ctx.dedup_history_saved,
            preview_note="repeated earlier prompt collapsed to back-reference",
        )
