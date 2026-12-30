"""Before a turn runs: the chat budget check, the ladder's lane/model override, and the execute_once kwargs.
After it: the ladder's offer for a next step."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from rat import model_ladder
from rat.adapters.base import Budget
from rat.budget_guard import BudgetExceededError, evaluate_chat_budget, usd_cap_reason
from rat.context_controller import turn_seconds
from rat.outcomes import RouteDecision, TurnOutcome
from rat.resource_policy import classify_task
from rat.turn_budget import turn_failed


@dataclass(frozen=True)
class BudgetVerdict:
    pinned_agent: str | None
    downgraded: bool


def check_budget(
    store, workdir: Path, chat_id: str, engine, prompt: str, pinned_agent: str | None, model: str | None,
    *, bypass_budget: bool, lean: bool, role: str, state=None,
) -> BudgetVerdict:
    """Refuse a primary turn once the chat budget or the Desk's dollar cap (`state.budget_usd`) is spent; in downgrade
    mode swap the pinned lane for a cheaper one."""
    if bypass_budget or lean or role != "primary":
        return BudgetVerdict(pinned_agent, False)
    if state is not None and (why := usd_cap_reason(store, state)):
        raise BudgetExceededError(why)
    b_eval = evaluate_chat_budget(
        store, workdir, chat_id, engine=engine, lane=pinned_agent, model=model,
        task_tier=classify_task(prompt).tier if prompt else "routine",
    )
    if b_eval.blocked and getattr(b_eval, "no_cheaper_lane", False):
        raise BudgetExceededError(
            f"chat token budget reached ({b_eval.spent_tokens:,} / {b_eval.cap_tokens:,} tok) and no cheaper lane "
            "to downgrade to is installed (agy or ollama) — raise it with `/budget <N>k` or turn it off with `/budget off`"
        )
    if b_eval.blocked:
        raise BudgetExceededError(
            f"chat token budget reached ({b_eval.spent_tokens:,} / {b_eval.cap_tokens:,} tok) — "
            "use `/budget <N>k` or `/budget mode downgrade`"
        )
    if b_eval.should_auto_downgrade and b_eval.target_downgrade_lane:
        return BudgetVerdict(b_eval.target_downgrade_lane, True)
    return BudgetVerdict(pinned_agent, False)


def apply_ladder(pinned_agent: str | None, model: str | None, ladder_plan) -> tuple[str | None, str | None]:
    """A ladder plan, when there is one, decides the lane and model."""
    if ladder_plan is None:
        return pinned_agent, model
    return ladder_plan.lane, ladder_plan.model


def build_exec_kwargs(
    *, agent: str, full_prompt: str, workdir: Path, model: str | None, use_worktree: bool, conv_id: str | None,
    decision: RouteDecision, tc, ladder_plan, ctx_decision, turn_id: str, role: str, mode: str, effort: str | None,
    state, warm_key: str, default_timeout: float, on_delta=None, on_progress=None, on_tool=None, on_step=None,
    on_route=None, cancel_event=None, steer_queue=None, user_prompt: str = "",
) -> dict:
    """The keyword arguments for `execute_once`. A fresh claude thread asks for `__NEW__`; a ladder plan adds a budget."""
    eff_conv_arg = conv_id if conv_id else ("__NEW__" if agent in ("claude", "claude_code") else None)
    trust = next((r.quota_trust for r in decision.runtimes if r.name == agent), "")
    kw: dict = {
        "agent": agent,
        "prompt": full_prompt,
        "workdir": workdir,
        "model": model,
        "use_worktree": use_worktree,
        "require_worktree": use_worktree,  # /bg asked for isolation: never quietly edit the folder instead
        "conversation_id": eff_conv_arg,
        "triaged_local": decision.triaged_local,
        "on_delta": on_delta,
        "base_ctx_tokens": tc.base_ctx,
        "on_progress": on_progress,
        "effort": None if ladder_plan is not None else effort,  # a rung's model already names its tier
        "mode": mode,
        "on_tool": on_tool,
        "on_step": on_step,
        "cancel_event": cancel_event,
        "lean_mode": getattr(state, "lean_mode", True),
        "warm_key": None if use_worktree else warm_key,
        "diet_state": state,
        "call_meta": {
            "turn_id": turn_id,
            "role": role,
            "chat_key": warm_key or "",
            "route_reason": ladder_plan.reason if ladder_plan is not None else decision.reason,
            "task_tier": decision.task_tier,
            # Log-only: a pinned lane skips routing, so decision.task_tier is "". Never feeds the turn caps.
            "logged_tier": decision.task_tier or (ladder_plan.tier if ladder_plan is not None else "")
            or (classify_task(user_prompt).tier if user_prompt else ""),
            "quota_trust": trust,
            "context_action": ctx_decision.action if ctx_decision is not None else "",
            "context_saved_tokens": tc.rotation_saved_tokens,
        },
    }
    if steer_queue is not None:
        kw["steer_queue"] = steer_queue
    if on_route is not None:
        kw["on_route"] = on_route
    if ladder_plan is not None:
        kw["budget"] = Budget(
            max_steps=10,
            max_seconds=turn_seconds("build", ladder_plan.tier, default_timeout),
            turn_token_cap=ladder_plan.cap_tokens, max_model_calls=ladder_plan.max_model_calls,
        )
    return kw


def ladder_offer(ladder_plan, original_prompt: str, outcome: TurnOutcome):
    """What the ladder does after this turn (climb one rung, or note the ceiling), or None."""
    return model_ladder.offer_after_turn(
        ladder_plan, original_prompt, outcome.response_text, outcome.result.diff,
        check_failed=outcome.check is not None and not outcome.check.passed,
        failed=turn_failed(outcome.result.exit_code, outcome.verdict.status, outcome.result.stopped_reason),
    )
