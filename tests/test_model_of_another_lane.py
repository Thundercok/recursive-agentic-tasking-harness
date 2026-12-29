"""A turn that RAT moves to another lane does not take the old lane's model along: `agy --model sonnet` died in 2 s."""
from __future__ import annotations

import pytest

from rat.config import WakeupConfig
from rat.models import runs_on
from rat.turn_adapter import resolve_model_effort


@pytest.mark.parametrize("agent, model", [
    ("agy-gemini", "sonnet"), ("agy-gemini", "opus"), ("agy-gemini", "qwen3:4b"),
    ("agy-claude", "haiku"), ("agy-cheap", "sonnet"), ("agy-orch", "opus"),
    ("claude", "gemini-4-neon-low"), ("claude_code", "qwen3:4b-instruct"), ("ollama", "sonnet"), ("ollama", "gemini-4-neon-low"),
])
def test_a_model_of_another_lane_is_dropped(tmp_path, agent: str, model: str) -> None:
    assert not runs_on(agent, model)
    got, _ = resolve_model_effort(WakeupConfig(state_dir=tmp_path), agent, model, None, lambda: "gemini-4-hydrogen-low")
    assert got != model and (got is None or runs_on(agent, got))


@pytest.mark.parametrize("agent, model", [
    ("agy-gemini", "gemini-4-neon-high"), ("agy-gemini", "gemini-9-brand-new"), ("agy-claude", "claude-opus-5-5-low"),
    ("agy-claude", "gemini-4-hydrogen-low"), ("agy-gemini", "claude-sonnet-5-5-high"),  # agy runs both on every lane
    ("agy-cheap", "claude-sonnet-5-5-low"), ("agy-cheap", "gemini-4-hydrogen-low"), ("agy-orch", "gemini-pro-orchestrator"),
    ("claude", "sonnet"), ("claude", "claude-opus-5-6"), ("claude_code", "m1"), ("ollama", "gemma4:e4b"), ("codex", "anything"),
])
def test_its_own_and_unknown_models_are_kept(tmp_path, agent: str, model: str) -> None:
    assert runs_on(agent, model)
    assert resolve_model_effort(WakeupConfig(state_dir=tmp_path), agent, model, "high", lambda: "x")[0] == model


def test_a_low_quota_switch_from_claude_runs_gemini_with_its_own_model(tmp_path) -> None:
    from rat.adapters import get_adapter

    model, effort = resolve_model_effort(WakeupConfig(state_dir=tmp_path), "agy-gemini", "sonnet", "medium", lambda: "x")
    assert get_adapter("agy-gemini", model=model, effort=effort).model.startswith("gemini-")


def test_a_quota_switch_leaves_the_model_behind(tmp_path, monkeypatch) -> None:
    """agy-claude is empty: on agy-gemini its own model would still draw on the empty Claude limit."""
    from rat import engine as engine_mod
    from rat.engine import WakeupEngine
    from rat.turn_plan import BudgetVerdict

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda **kw: kw["preferred"])
    for moved, want in ((True, None), (False, "claude-sonnet-5-5-high")):
        monkeypatch.setattr(engine_mod, "check_budget", lambda *a, moved=moved, **k: BudgetVerdict("agy-gemini", moved))
        _, model, _ = eng._plan_route("fix it", tmp_path, "c", eng.store.load_state(), "k", "agy-claude", "claude-sonnet-5-5-high",
                                      [], bypass_budget=False, lean=False, role="check_fix")
        assert model == want
