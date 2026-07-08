"""routing.choose_agent as a plain function: no engine, no store, no probing."""
from __future__ import annotations

import random
from pathlib import Path

import pytest

from rat import routing
from rat.config import WakeupConfig
from rat.learned_router import LearnedRouter
from rat.outcomes import RuntimeStatus


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("RAT_ROUTER", "RAT_STICKY_ROUTING", "RAT_CHEAP_LIGHT", "RAT_RESOURCE_POLICY"):
        monkeypatch.delenv(name, raising=False)


def _rt(name: str, available: bool = True, healthy: bool = True) -> RuntimeStatus:
    return RuntimeStatus(name, available, f"/bin/{name}" if available else None, healthy, "note")


def _pick(tmp_path: Path, runtimes, **kw):
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    router = LearnedRouter(tmp_path / "router.json", rng=random.Random(1))
    return routing.choose_agent(cfg, router, tuple(runtimes), **kw)


ALL = ("claude", "agy-claude", "agy-gemini", "ollama")


def test_pinned_lane_wins_and_unknown_or_missing_lanes_raise(tmp_path: Path) -> None:
    rts = [_rt(n) for n in ALL]
    assert _pick(tmp_path, rts, preferred="claude").agent == "claude"
    with pytest.raises(ValueError):
        _pick(tmp_path, rts, preferred="nope")
    with pytest.raises(RuntimeError):
        _pick(tmp_path, [_rt("claude", available=False), _rt("ollama")], preferred="claude")


def test_local_only_needs_ollama(tmp_path: Path) -> None:
    assert _pick(tmp_path, [_rt(n) for n in ALL], local_only=True).agent == "ollama"
    with pytest.raises(RuntimeError):
        _pick(tmp_path, [_rt("claude")], local_only=True)


def test_no_agent_at_all_raises(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError):
        _pick(tmp_path, [_rt(n, available=False) for n in ALL])


def test_unhealthy_lanes_are_a_fallback_not_a_dead_end(tmp_path: Path) -> None:
    dec = _pick(tmp_path, [_rt(n, healthy=False) for n in ALL], prompt="fix io.py")
    assert dec.reason.startswith("fallback")
