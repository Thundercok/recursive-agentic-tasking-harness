"""Local-first escalation: a low-confidence Ollama answer is retried once on a cloud lane.

Every failure path keeps the local answer and says why in the note, so a turn never ends worse than it started.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from rat.intent import assess_local_confidence
from rat.outcomes import RouteDecision, TurnOutcome
from rat.prompt_cache import filter_unchanged_resumed_context
from rat.prompting import build_contextual_prompt, frame_prompt


@dataclass(frozen=True)
class Escalation:
    outcome: TurnOutcome  # the answer to keep: the cloud one after a successful escalation, else the local one
    agent: str
    label: Literal["verified", "low", ""]
    note: str
    escalated_from: str | None


def escalate_local(
    engine,
    outcome: TurnOutcome,
    agent: str,
    decision: RouteDecision,
    prompt: str,
    workdir: Path,
    chat_id: str,
    state,
    chat_key: str,
    mode: str,
    tc,
    *,
    recent_turns: list,
    history_chars: int,
    turn_id: str,
    cancelled: bool,
    auto_escalate: bool,
    effort: str | None,
    on_delta,
    on_tool,
    cancel_event,
    on_switch=None,
) -> Escalation:
    """Judge a triaged-local answer; if it is low-confidence and `auto_escalate`, rerun it on a cloud lane.

    `tc` supplies state_block, proj_instructions, radar_block and eff_bypass (a TurnContext).
    """
    if cancelled or not decision.triaged_local or agent != "ollama":
        return Escalation(outcome, agent, "", "", None)
    label, note = assess_local_confidence(prompt, outcome.response_text)
    if label != "low" or not auto_escalate:
        return Escalation(outcome, agent, label, note, None)
    try:
        cloud_dec = engine.choose_agent(prompt=prompt, preferred=None, allow_local_triage=False)
    except (RuntimeError, ValueError) as exc:
        return Escalation(outcome, agent, label, f"{note}; escalation unavailable: {exc}", None)
    if cloud_dec.agent == "ollama":
        return Escalation(outcome, agent, label, f"{note}; escalation unavailable: no cloud agent", None)

    c_agent = cloud_dec.agent
    if on_switch is not None:
        on_switch(agent, c_agent, None, f"low confidence: {note}")
    c_conv = engine.store.get_conversation_id(workdir, c_agent, state, chat_id=chat_id) if c_agent.startswith("agy") else None
    c_resumed = bool(c_conv and not tc.eff_bypass)
    c_state, c_inst = tc.state_block, tc.proj_instructions
    if c_resumed and c_conv:
        c_state, c_inst, _ = filter_unchanged_resumed_context(
            f"{chat_key}:{c_agent}:{c_conv}",
            state_block=tc.state_block,
            project_instructions=tc.proj_instructions,
            state_dir=engine.store.cfg.state_dir,
        )
    if c_conv:
        c_base = f"{c_state.strip()}\n\nCurrent user request:\n{prompt}" if c_state.strip() else prompt
    else:
        c_base = build_contextual_prompt(
            prompt, recent_turns, state_block=tc.state_block, bypass_diet=tc.eff_bypass, max_chars=history_chars
        )
    c_prompt = frame_prompt(
        c_base, mode, radar_block=tc.radar_block, project_instructions=c_inst, include_reply_style=not c_resumed
    )
    try:
        cloud_outcome = engine.execute_once(
            agent=c_agent,
            prompt=c_prompt,
            workdir=workdir,
            use_worktree=False,
            conversation_id=c_conv,
            triaged_local=False,
            on_delta=on_delta,
            effort=effort,
            mode=mode,
            on_tool=on_tool,
            cancel_event=cancel_event,
            call_meta={
                "turn_id": turn_id,
                "role": "escalation",
                "chat_key": chat_key,
                "route_reason": f"escalated from ollama: {note}",
                "task_tier": decision.task_tier,
                "quota_trust": next((r.quota_trust for r in decision.runtimes if r.name == c_agent), ""),
            },
        )
    except Exception as exc:  # keep the local result; report the failure
        return Escalation(outcome, agent, label, f"{note}; escalation to {c_agent} failed: {exc}", None)
    if cloud_outcome.result.exit_code == 0:
        # cloud answer is not independently verified, so no label
        return Escalation(cloud_outcome, c_agent, "", f"auto-escalated from local ({note})", "ollama")
    return Escalation(
        outcome, agent, label, f"{note}; escalation to {c_agent} failed (exit {cloud_outcome.result.exit_code})", None
    )
