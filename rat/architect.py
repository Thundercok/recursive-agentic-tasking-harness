"""Automatic Top-Brain Architect -> Workhorse Builder split for complex build turns.

Triggers transparently inside `RatApplication` on complex unpinned `build` requests so the user
never has to change habits or type `/split`. Falls back seamlessly to a normal single-pass turn
whenever disabled (`RAT_AUTO_ARCHITECT=0`), inapplicable, or if the planning scout fails.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable

from rat.adapters.base import Budget
from rat.automode import resolve_mode
from rat.lanes import canonical
from rat.log import warn
from rat.models import get_agy_catalog
from rat.order import is_rats_own, parse_order
from rat.outcomes import TurnOutcome
from rat.resource_policy import classify_task
from rat.vitals import is_correction

ARCHITECT_MARK = "[ARCHITECT BLUEPRINT]"
_ARCHITECT_CAP_TOKENS = 120_000
_ARCHITECT_MAX_CALLS = 12
_ARCHITECT_MAX_SECONDS = 180.0


def auto_architect_enabled() -> bool:
    return os.environ.get("RAT_AUTO_ARCHITECT", "1").strip().lower() not in ("0", "false", "no", "off")


def architect_builder_pair(lane: str, state_dir: Path | None = None) -> tuple[str, str, str, str] | None:
    """Return `(architect_model, architect_effort, builder_model, builder_effort)` for `lane`, or None."""
    ln = canonical(lane or "")
    if ln == "claude":
        return ("opus", "high", "sonnet", "medium")
    if ln == "agy-gemini":
        return ("gemini-4-neon-high", "high", "gemini-4-neon-medium", "medium")
    if ln == "agy-claude":
        slugs = {slug for slug, _ in get_agy_catalog(state_dir)}
        top = "claude-opus-5-5-high" if "claude-opus-5-5-high" in slugs else "claude-sonnet-5-5-high"
        return (top, "high", "claude-sonnet-5-5-medium", "medium")
    return None


def _architect_prompt(task: str) -> str:
    return (
        "Inspect the relevant files in this repository and produce a concise, concrete implementation blueprint "
        "for a builder agent. Do NOT modify any files.\n"
        "Keep the blueprint under 450 words with:\n"
        "1. Exact file paths and functions/classes to change (check cross-language/cross-module counterparts too).\n"
        "2. Key invariants, edge cases, and what NOT to break.\n"
        "3. Exact test or verification check to run.\n\n"
        f"[TASK]\n{task.strip()}\n[/TASK]"
    )


def _builder_prompt(task: str, blueprint: str) -> str:
    return (
        "Execute the task below following this verified Architect Blueprint. "
        "If a file detail in the blueprint differs from actual code, adapt cleanly without breaking its invariants.\n\n"
        f"[TASK]\n{task.strip()}\n[/TASK]\n\n"
        f"{ARCHITECT_MARK}\n{blueprint.strip()}\n[/ARCHITECT BLUEPRINT]"
    )


def should_auto_architect(prompt: str, mode: str | None, pinned_model: str | None,
                          *, bypass_diet: bool = False, has_split: bool = False) -> bool:
    """Pure eligibility check before probing runtimes."""
    if not auto_architect_enabled() or has_split or bypass_diet or pinned_model:
        return False
    text = (prompt or "").strip()
    if not text or ARCHITECT_MARK in text:
        return False
    if resolve_mode(text, mode or "build") != "build":
        return False
    if is_rats_own(text) or parse_order(text) is not None or is_correction(text):
        return False
    return classify_task(text).tier == "complex"


def maybe_run_architect_turn(
    engine: Any,
    request: Any,
    workdir: Path,
    *,
    callbacks: dict[str, Callable[..., Any]],
    extra_kw: dict[str, Any],
) -> TurnOutcome | None:
    """Run Pass 1 (Top-Brain Architect) -> Pass 2 (Workhorse Builder) when eligible; None to run normal path."""
    if not should_auto_architect(
        request.prompt,
        request.mode,
        request.model,
        bypass_diet=bool(request.bypass_diet),
        has_split=bool(request.split),
    ):
        return None
    # Guard against Mock engines in unit tests that lack real routing/store attributes
    if not hasattr(engine, "store") or not hasattr(engine, "choose_agent") or not hasattr(engine, "execute_once"):
        return None
    try:
        decision = engine.choose_agent(prompt=request.prompt, preferred=request.pinned_agent)
    except (RuntimeError, ValueError, OSError):
        return None
    state_dir = getattr(getattr(engine, "cfg", None), "state_dir", None)
    pair = architect_builder_pair(decision.agent, state_dir if isinstance(state_dir, Path) else None)
    if pair is None:
        return None
    arch_model, arch_effort, build_model, build_effort = pair
    cancel = request.cancel_event
    if cancel is not None and cancel.is_set():
        return None

    on_node = callbacks.get("on_node")
    on_switch = callbacks.get("on_switch")
    if on_node is not None:
        on_node("architect")
    if on_switch is not None:
        on_switch(decision.agent, decision.agent, arch_model, "complex task: top-brain blueprint first")

    budget = Budget(
        max_seconds=_ARCHITECT_MAX_SECONDS,
        turn_token_cap=_ARCHITECT_CAP_TOKENS,
        max_model_calls=_ARCHITECT_MAX_CALLS,
    )
    try:
        plan_out = engine.execute_once(
            decision.agent,
            _architect_prompt(request.prompt),
            workdir=workdir,
            budget=budget,
            model=arch_model,
            use_worktree=False,
            effort=arch_effort,
            mode="plan",
            on_delta=None,  # silent planning pass: avoid streaming two separate replies into one bubble
            on_progress=callbacks.get("on_progress"),
            on_tool=callbacks.get("on_tool"),
            on_step=callbacks.get("on_step"),
            on_route=callbacks.get("on_route"),
            cancel_event=cancel,
            call_meta={
                "role": "architect",
                "route_reason": f"auto-architect ({arch_model} -> {build_model})",
                "task_tier": "complex",
            },
        )
    except (RuntimeError, ValueError, OSError) as exc:
        warn("architect: planning pass failed (%s); falling back to direct turn", exc)
        return None

    blueprint = (plan_out.response_text or "").strip()
    if (cancel is not None and cancel.is_set()) or plan_out.result.exit_code != 0 or len(blueprint) < 40:
        return None

    if on_switch is not None:
        on_switch(decision.agent, decision.agent, build_model, f"blueprint ready -> building on {build_model}")

    return engine.execute_chat_turn(
        _builder_prompt(request.prompt, blueprint),
        workdir,
        request.chat_id,
        request.state,
        pinned_agent=decision.agent,
        model=build_model,
        effort=request.effort if (request.effort and request.effort != "auto") else build_effort,
        mode="build",
        use_worktree=request.use_worktree,
        bypass_diet=request.bypass_diet,
        cancel_event=cancel,
        route_text=request.prompt,
        saved_as=request.prompt,
        **callbacks,
        **extra_kw,
    )
