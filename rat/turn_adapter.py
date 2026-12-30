"""Run one agent call: pick model and effort, build the adapter, send it cold or through the warm pool."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Callable

from rat.adapters import AgyAdapter, get_adapter
from rat.adapters.base import AgentResult, Budget
from rat.config import WakeupConfig
from rat.models import default_effort_for_model, runs_on
from rat.turn_budget import claude_default_effort, claude_default_model

_CLAUDE = ("claude", "claude_code")
FORK_PREFIX = "fork:"  # conversation_id "fork:<session id>": a new session forked from <session id>


def resolve_model_effort(
    cfg: WakeupConfig, agent: str, model: str | None, effort: str | None, cheap_agy_model: Callable[[], str],
    task_tier: str | None = None,
) -> tuple[str | None, str | None]:
    if model and not runs_on(agent, model):  # the turn was moved here from another lane, and its model came along
        model = None
    pinned_model = bool(model)
    eff_model = model or (cfg.local_model if agent == "ollama" else (cheap_agy_model() if agent == "agy-cheap" else None))
    tier = (task_tier or "").strip().lower()
    if not eff_model and agent in _CLAUDE:
        eff_model = claude_default_model()  # unpinned Claude turns defaulted to Opus: 60% of spend
    if (
        not pinned_model
        and agent in _CLAUDE
        and eff_model
        and eff_model.lower().startswith("opus")
        and tier in ("light", "routine")
        and os.environ.get("RAT_ALLOW_ROUTINE_OPUS", "0").strip().lower() in ("0", "false", "no", "off", "")
    ):
        eff_model = "sonnet"
    if effort == "auto":  # nobody picked one: Claude goes by the task's tier, other lanes by the model's own
        effort = None if agent in _CLAUDE else default_effort_for_model(agent, eff_model)
    if not effort and agent in _CLAUDE:
        effort = claude_default_effort(tier or None)
    return eff_model, effort


def build_adapter(
    agent: str, model: str | None, effort: str | None, conversation_id: str | None, mode: str, lean_mode: bool,
    factory=None,
):
    """Return (adapter, conversation id to resume). `__NEW__` starts a persisted conversation. `fork:<id>` starts
    a new Claude session from a copy of session <id> (`--resume <id> --fork-session`), so it reuses that session's
    cached context; on any other lane it starts a fresh conversation."""
    fork = bool(conversation_id) and conversation_id.startswith(FORK_PREFIX)
    if fork:
        conversation_id = conversation_id[len(FORK_PREFIX):] if agent in _CLAUDE else None
        fork = bool(conversation_id)
    persist = conversation_id == "__NEW__" or bool(conversation_id)
    conv = None if conversation_id == "__NEW__" else conversation_id
    adp = (factory or get_adapter)(agent, model=model, conversation_id=conv, effort=effort, mode=mode)
    if agent in _CLAUDE and hasattr(adp, "persist_session"):
        adp.persist_session = persist  # type: ignore[attr-defined]
    if fork and hasattr(adp, "fork_session"):
        adp.fork_session = True  # type: ignore[attr-defined]
    if hasattr(adp, "lean_mode"):
        adp.lean_mode = lean_mode  # type: ignore[attr-defined]
    return adp, conv


def call_adapter(
    warm_pool, adp, agent: str, prompt: str, run_dir: Path, budget: Budget, *, warm_key: str | None,
    effort: str | None, mode: str, lean_mode: bool, conv_id: str | None, on_delta=None,
    base_ctx_tokens: int = 0, on_progress=None, on_tool=None, on_step=None, cancel_event=None, steer_queue=None,
) -> tuple[AgentResult, int]:
    """Run the turn; returns (result, cache-read tokens). Only a warm agy session reports cache reads."""
    if warm_key and isinstance(adp, AgyAdapter) and adp.binary == "agy":
        return warm_pool.run_turn(
            skey=warm_key, binary="agy", agent_name=agent, workdir=run_dir,
            model=adp.model,  # the lane default the cold path would pass to --model
            effort=effort, mode=mode, lean_mode=lean_mode, conversation_id=conv_id, prompt=prompt, budget=budget,
            on_delta=on_delta, base_ctx_tokens=base_ctx_tokens, on_progress=on_progress, on_tool=on_tool,
            on_step=on_step, cancel_event=cancel_event,
        )
    run_kw: dict = {
        "on_delta": on_delta, "base_ctx_tokens": base_ctx_tokens, "on_progress": on_progress,
        "on_tool": on_tool, "on_step": on_step, "cancel_event": cancel_event,
    }
    if steer_queue is not None and getattr(adp, "supports_live_steer", False):
        run_kw["steer_queue"] = steer_queue
    return adp.run(prompt, run_dir, budget, **run_kw), 0
