"""Adapter contract: one run() signature for every lane, so the engine makes one call instead of a ladder of lane-name
lists that drift apart (agy-orch was missing from the cancel list, so Ctrl+C could not stop it)."""
from __future__ import annotations

import inspect
import threading
from pathlib import Path

import pytest

import agent_p_core.engine as engine_mod
from agent_p_core.adapters import ADAPTER_ALIASES, AgentAdapter, AgentResult, Budget, adapter_class
from agent_p_core.config import WakeupConfig
from agent_p_core.engine import WakeupEngine

HOOKS = dict(on_delta=None, base_ctx_tokens=0, on_progress=None, on_tool=None, on_step=None, cancel_event=None)
ADAPTER_CLASSES = sorted(set(ADAPTER_ALIASES.values()), key=lambda c: c.__name__)


@pytest.mark.parametrize("cls", ADAPTER_CLASSES, ids=lambda c: c.__name__)
def test_every_adapter_accepts_the_turn_hooks(cls: type[AgentAdapter]) -> None:
    inspect.signature(cls.run).bind(object(), "task", Path("."), Budget(), **HOOKS)


@pytest.mark.parametrize("agent", sorted(ADAPTER_ALIASES))
def test_cancel_reaches_every_lane_even_without_live_callbacks(
    agent: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: dict = {}

    class Recorder(AgentAdapter):
        name = agent

        def version(self) -> str:
            return "test"

        def run(self, task, workdir, budget, **hooks):  # type: ignore[override]
            seen.update(hooks)
            return AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name=agent)

    monkeypatch.setattr(engine_mod, "get_adapter", lambda *a, **k: Recorder())
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    cancel = threading.Event()
    eng.execute_once(agent, "hi", tmp_path, use_worktree=False, cancel_event=cancel)
    assert seen.get("cancel_event") is cancel


@pytest.mark.parametrize(
    "agent,stateful",
    [
        ("agy", True), ("agy-orch", True), ("orch", True), ("orchestrator", True), ("antigravity", True),
        ("claude", True), ("claude_code", True),
        ("ollama", False), ("local", False), ("gemini", False), ("codex", False),
    ],
)
def test_stateful_comes_from_the_adapter_not_the_lane_name(agent: str, stateful: bool) -> None:
    assert adapter_class(agent).stateful is stateful


def test_unknown_lane_is_refused() -> None:
    with pytest.raises(ValueError):
        adapter_class("nope")
