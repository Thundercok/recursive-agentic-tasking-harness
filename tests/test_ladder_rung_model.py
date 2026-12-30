"""A model-ladder rung runs on its own model: the session effort must not re-tier it (low/high rungs ran neon-medium)."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import turn_plan
from rat.model_ladder import LADDER
from rat.models import resolve_agy_model_and_effort


def _kw(**over):
    decision = SimpleNamespace(runtimes=[], triaged_local=False, reason="r", task_tier="routine")
    tc = SimpleNamespace(base_ctx=7, rotation_saved_tokens=3)
    base = dict(agent="agy-gemini", full_prompt="p", workdir=Path("/tmp/w"), model=None, use_worktree=False,
                conv_id=None, decision=decision, tc=tc, ladder_plan=None, ctx_decision=None, turn_id="t",
                role="primary", mode="build", effort="medium", state=SimpleNamespace(), warm_key="k",
                default_timeout=60.0)
    base.update(over)
    return turn_plan.build_exec_kwargs(**base)


@pytest.mark.parametrize("rung", LADDER, ids=lambda r: r.model)
def test_rung_model_survives_session_effort(rung) -> None:
    plan = SimpleNamespace(tier="routine", lane=rung.lane, model=rung.model, reason="ladder", cap_tokens=None, max_model_calls=None)
    kw = _kw(model=rung.model, ladder_plan=plan)
    assert resolve_agy_model_and_effort(kw["model"], kw["effort"])[0] == rung.model


def test_a_routine_turn_has_time_for_its_calls() -> None:
    """40 calls of about 11 s do not fit in the default 300 s."""
    def seconds(tier: str) -> float:
        plan = SimpleNamespace(tier=tier, reason="ladder", cap_tokens=None, max_model_calls=None)
        return _kw(ladder_plan=plan)["budget"].max_seconds

    assert [seconds(t) for t in ("light", "routine", "complex")] == [60, 120, 120]


def test_session_effort_still_applies_without_a_ladder() -> None:
    assert _kw()["effort"] == "medium"
