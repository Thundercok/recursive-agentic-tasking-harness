"""The dock's quota row marks the quota the selected agent and model draw from."""
from __future__ import annotations

import re
import time
from types import SimpleNamespace

import pytest

from agent_p_core.lanes import quota_pool
from agent_p_core.style import BOLD, C_BRIGHT
from agent_p_core.ui.dock import _dock_quota_row

_ANSI = re.compile(r"\x1b\[[0-9;]*m")


@pytest.mark.parametrize("agent,model,pool", [
    ("claude", None, "claude"),
    ("claude", "opus", "claude"),
    ("agy-claude", None, "agy-claude"),
    ("agy-gemini", None, "agy-gemini"),
    ("agy-orch", None, "agy-gemini"),
    ("agy-cheap", None, "agy-gemini"),               # default model is a Gemini one
    ("agy-cheap", "claude-sonnet-5-5-low", "agy-claude"),
    ("agy-claude", "gemini-4-hydrogen-low", "agy-gemini"),  # the model decides which Antigravity quota
    ("agy", None, "agy-claude"),                      # aliases resolve
    ("ollama", None, None),
    ("codex", None, None),
    (None, None, None),
])
def test_quota_pool(agent, model, pool) -> None:
    assert quota_pool(agent, model) == pool


class _Store:
    def read_agy_limits(self):
        now = time.time()
        return {"agy-claude": {"updated_at": now}, "agy-gemini": {"updated_at": now}}

    def effective_agy_quota(self, lane):
        return {"agy-claude": (50.0, 60.0), "agy-gemini": (20.0, 90.0)}[lane]

    def read_claude_limits(self):
        return 43.0, 79.0

    def claude_limits_age(self):
        return 5


def _row(active):
    return _dock_quota_row(SimpleNamespace(store=_Store()), active=active)


def test_selected_quota_shows_only_active_pool() -> None:
    raw = _row("agy-gemini")
    plain = _ANSI.sub("", raw)
    assert "agy-gemini" in plain
    assert "7d" in plain and "20%" in plain and "5h" in plain and "90%" in plain
    assert "agy-claude" not in plain
    assert "claude" not in plain
    assert "/quota sync" not in plain


def test_blocked_quota_row_says_blocked_with_recovery() -> None:
    class _Blocked(_Store):
        def effective_agy_quota(self, lane):
            return (0.0, 40.0)

    plain = _ANSI.sub("", _dock_quota_row(SimpleNamespace(store=_Blocked()), active="agy-gemini"))
    assert "✕ blocked" in plain
    assert "recovery unknown" in plain  # no engine cfg here, so the reset time cannot be read


def test_no_selection_is_empty_unless_local() -> None:
    assert _row(None) == ""
    local_plain = _ANSI.sub("", _dock_quota_row(SimpleNamespace(store=_Store()), active=None, is_local=True))
    assert "local · no quota" in local_plain


def test_selected_quota_without_data_says_so() -> None:
    class _Empty(_Store):
        def read_claude_limits(self):
            return None, None

    plain = _ANSI.sub("", _dock_quota_row(SimpleNamespace(store=_Empty()), active="claude"))
    assert "claude not synced  (/quota sync)" in plain


@pytest.mark.parametrize("agent,model,pool", [
    ("agy-claude", None, "agy-claude"),
    ("agy-claude", "gemini-4-hydrogen-low", "agy-gemini"),
    ("agy-orch", None, "agy-gemini"),
])
def test_turn_spend_goes_to_the_quota_the_dock_marks(tmp_path, monkeypatch, agent, model, pool) -> None:
    from pathlib import Path

    from agent_p_core.adapters.base import AgentResult
    from agent_p_core.config import WakeupConfig
    from agent_p_core.engine import WakeupEngine

    class _Fake:
        name = "fake"

        def run(self, _task, workdir: Path, _budget, **_hooks):
            return AgentResult(stdout="done", stderr="", exit_code=0, diff="", tokens=5000, agent_name=agent)

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr("agent_p_core.engine.get_adapter", lambda *_a, **_kw: _Fake())
    charged: list = []
    monkeypatch.setattr(eng.store, "record_agy_usage", lambda lane, tok: charged.append(lane))
    proj = tmp_path / "proj"
    proj.mkdir()
    eng.execute_once(agent, "hi", proj, model=model)
    assert charged == [pool]


def test_picker_line_shows_the_quota_under_the_cursor() -> None:
    from agent_p_core.ui.dock import selected_quota_line

    eng = SimpleNamespace(store=_Store())
    assert _ANSI.sub("", selected_quota_line(eng, "agy-orch", "gemini-pro-orchestrator")) == \
        "uses agy-gemini quota · 20%/90% left (7d/5h)"
    assert _ANSI.sub("", selected_quota_line(eng, "agy-claude", "claude-opus-5-5-high")) == \
        "uses agy-claude quota · 50%/60% left (7d/5h)"
    assert _ANSI.sub("", selected_quota_line(eng, "claude", "opus")) == "uses claude quota · 79%/43% left (7d/5h)"
    assert _ANSI.sub("", selected_quota_line(eng, "ollama", "qwen3:4b")) == "local · no quota"
    assert selected_quota_line(eng, None, None) == ""
