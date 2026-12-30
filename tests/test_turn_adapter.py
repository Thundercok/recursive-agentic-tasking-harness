"""turn_adapter: model/effort defaults, adapter set-up, and warm-pool vs cold dispatch for one agent call."""
from __future__ import annotations

from pathlib import Path

from rat import turn_adapter
from rat.adapters.base import AgentResult, Budget
from rat.config import WakeupConfig


def _cfg(tmp_path):
    return WakeupConfig(state_dir=tmp_path / "s")


def test_explicit_model_and_effort_win(tmp_path):
    assert turn_adapter.resolve_model_effort(_cfg(tmp_path), "claude", "m1", "high", lambda: "cheap") == ("m1", "high")


def test_ollama_uses_local_model(tmp_path):
    cfg = _cfg(tmp_path)
    assert turn_adapter.resolve_model_effort(cfg, "ollama", None, None, lambda: "cheap") == (cfg.local_model, None)


def test_agy_cheap_asks_the_picker(tmp_path):
    assert turn_adapter.resolve_model_effort(_cfg(tmp_path), "agy-cheap", None, None, lambda: "cheap") == ("cheap", None)


def test_unpinned_claude_gets_defaults(tmp_path, monkeypatch):
    monkeypatch.setattr(turn_adapter, "claude_default_model", lambda: "sonnet-x")
    monkeypatch.setattr(turn_adapter, "claude_default_effort", lambda tier=None: "low")
    assert turn_adapter.resolve_model_effort(_cfg(tmp_path), "claude_code", None, None, lambda: "c") == ("sonnet-x", "low")


def test_pinned_opus_is_respected_while_unpinned_default_opus_downgrades_on_routine(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_ALLOW_ROUTINE_OPUS", raising=False)
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_EFFORT", raising=False)
    # Explicit user pin to opus must NEVER be silently downgraded behind the user's back
    assert turn_adapter.resolve_model_effort(
        _cfg(tmp_path), "claude_code", "opus", None, lambda: "c", task_tier="routine",
    ) == ("opus", "medium")
    assert turn_adapter.resolve_model_effort(
        _cfg(tmp_path), "claude_code", "opus", None, lambda: "c", task_tier="light",
    ) == ("opus", "low")
    # Unpinned turn when RAT_CLAUDE_DEFAULT_MODEL=opus still guards light/routine unless RAT_ALLOW_ROUTINE_OPUS=1
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", "opus")
    assert turn_adapter.resolve_model_effort(
        _cfg(tmp_path), "claude_code", None, None, lambda: "c", task_tier="routine",
    ) == ("sonnet", "medium")
    assert turn_adapter.resolve_model_effort(
        _cfg(tmp_path), "claude_code", None, None, lambda: "c", task_tier="light",
    ) == ("sonnet", "low")
    assert turn_adapter.resolve_model_effort(
        _cfg(tmp_path), "claude_code", None, None, lambda: "c", task_tier="complex",
    ) == ("opus", "medium")
    monkeypatch.setenv("RAT_ALLOW_ROUTINE_OPUS", "1")
    assert turn_adapter.resolve_model_effort(
        _cfg(tmp_path), "claude_code", None, None, lambda: "c", task_tier="routine",
    ) == ("opus", "medium")


class _Adp:
    persist_session = None
    lean_mode = None
    supports_live_steer = True

    def __init__(self):
        self.seen = None

    def run(self, prompt, run_dir, budget, **kw):
        self.seen = kw
        return AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="x")


def test_build_adapter_new_conversation(monkeypatch):
    adp = _Adp()
    got = {}
    monkeypatch.setattr(turn_adapter, "get_adapter", lambda agent, **kw: got.update(kw) or adp)
    out, conv = turn_adapter.build_adapter("claude", "m", "low", "__NEW__", "build", False)
    assert out is adp and conv is None and got["conversation_id"] is None
    assert adp.persist_session is True and adp.lean_mode is False


def test_build_adapter_no_conversation_does_not_persist(monkeypatch):
    adp = _Adp()
    monkeypatch.setattr(turn_adapter, "get_adapter", lambda agent, **kw: adp)
    _, conv = turn_adapter.build_adapter("claude", "m", "low", None, "build", True)
    assert conv is None and adp.persist_session is False


def test_cold_run_passes_steer_queue_when_supported(tmp_path):
    adp = _Adp()
    res, cache = turn_adapter.call_adapter(
        None, adp, "claude", "p", tmp_path, Budget(max_steps=1), warm_key=None, effort=None, mode="build",
        lean_mode=True, conv_id=None, steer_queue="Q",
    )
    assert cache == 0 and adp.seen["steer_queue"] == "Q"


def test_cold_run_skips_steer_queue_when_unsupported(tmp_path):
    adp = _Adp()
    adp.supports_live_steer = False
    turn_adapter.call_adapter(
        None, adp, "claude", "p", tmp_path, Budget(max_steps=1), warm_key=None, effort=None, mode="build",
        lean_mode=True, conv_id=None, steer_queue="Q",
    )
    assert "steer_queue" not in adp.seen


def test_warm_key_routes_agy_through_pool(tmp_path, monkeypatch):
    class FakeAgy:
        binary = "agy"
        model = "gm"

    monkeypatch.setattr(turn_adapter, "AgyAdapter", FakeAgy)
    calls = {}

    class Pool:
        def run_turn(self, **kw):
            calls.update(kw)
            return AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name="agy"), 42

    res, cache = turn_adapter.call_adapter(
        Pool(), FakeAgy(), "agy", "p", Path(tmp_path), Budget(max_steps=1), warm_key="k", effort="e", mode="build",
        lean_mode=True, conv_id="c1",
    )
    assert cache == 42 and calls["skey"] == "k" and calls["model"] == "gm" and calls["conversation_id"] == "c1"
