"""turn_plan: the budget check, the ladder override, the execute_once kwargs and the ladder's offer."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import turn_plan
from rat.budget_guard import BudgetExceededError

W = Path("/tmp/w")


def _eval(blocked=False, downgrade=False, lane="ollama"):
    return SimpleNamespace(blocked=blocked, should_auto_downgrade=downgrade, target_downgrade_lane=lane,
                           spent_tokens=10, cap_tokens=5)


def _check(monkeypatch, ev, **kw):
    monkeypatch.setattr(turn_plan, "evaluate_chat_budget", lambda *a, **k: ev)
    args = dict(bypass_budget=False, lean=False, role="primary")
    args.update(kw)
    return turn_plan.check_budget(None, W, "c", None, "hi", "claude", None, **args)


def test_under_budget_changes_nothing(monkeypatch) -> None:
    assert _check(monkeypatch, _eval()) == turn_plan.BudgetVerdict("claude", False)


def test_a_spent_budget_refuses_the_turn(monkeypatch) -> None:
    with pytest.raises(BudgetExceededError, match="10 / 5"):
        _check(monkeypatch, _eval(blocked=True))


def test_downgrade_mode_swaps_the_lane(monkeypatch) -> None:
    assert _check(monkeypatch, _eval(downgrade=True)) == turn_plan.BudgetVerdict("ollama", True)


@pytest.mark.parametrize("kw", [{"bypass_budget": True}, {"lean": True}, {"role": "check_escalation"}])
def test_bypass_lean_and_non_primary_skip_the_check(monkeypatch, kw) -> None:
    assert _check(monkeypatch, _eval(blocked=True), **kw) == turn_plan.BudgetVerdict("claude", False)


def test_ladder_decides_lane_and_model_only_when_present() -> None:
    assert turn_plan.apply_ladder("a", "m", None) == ("a", "m")
    assert turn_plan.apply_ladder("a", "m", SimpleNamespace(lane="b", model="n")) == ("b", "n")


def _kw(**over):
    decision = SimpleNamespace(runtimes=[SimpleNamespace(name="claude", quota_trust="high")], triaged_local=False,
                               reason="r", task_tier="routine")
    tc = SimpleNamespace(base_ctx=7, rotation_saved_tokens=3)
    base = dict(agent="claude", full_prompt="p", workdir=W, model=None, use_worktree=False, conv_id=None,
                decision=decision, tc=tc, ladder_plan=None, ctx_decision=None, turn_id="t", role="primary",
                mode="build", effort=None, state=SimpleNamespace(), warm_key="k", default_timeout=60.0)
    base.update(over)
    return turn_plan.build_exec_kwargs(**base)


def test_a_fresh_claude_thread_asks_for_new() -> None:
    assert _kw()["conversation_id"] == "__NEW__"
    assert _kw(agent="codex")["conversation_id"] is None
    assert _kw(conv_id="abc")["conversation_id"] == "abc"


def test_call_meta_and_warm_key() -> None:
    kw = _kw()
    assert kw["call_meta"]["quota_trust"] == "high" and kw["call_meta"]["route_reason"] == "r"
    assert kw["warm_key"] == "k" and _kw(use_worktree=True)["warm_key"] is None
    assert "budget" not in kw and "steer_queue" not in kw


def test_ladder_plan_adds_a_budget_and_its_reason() -> None:
    plan = SimpleNamespace(tier="complex", reason="ladder", cap_tokens=500, max_model_calls=4)
    kw = _kw(ladder_plan=plan, steer_queue="q")
    assert kw["budget"].turn_token_cap == 500 and kw["budget"].max_model_calls == 4 and kw["budget"].max_seconds == 120
    assert kw["call_meta"]["route_reason"] == "ladder" and kw["steer_queue"] == "q"
