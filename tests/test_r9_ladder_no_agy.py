"""With the model ladder on but no agy installed, a turn routes to an installed lane instead of failing every time
with "Agent `agy-gemini` not found on PATH"."""
from __future__ import annotations

from pathlib import Path

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import RuntimeStatus


def test_ladder_without_agy_is_skipped(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("RAT_LADDER", "big")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    eng.probe_runtimes = lambda: (RuntimeStatus("claude", True, "/x/claude", True, "ready"),  # type: ignore[method-assign]
                                  RuntimeStatus("agy-gemini", False, None, False, "not installed"))
    plan = eng._ladder_plan("fix the parser bug", tmp_path, "c1", "k", None, None, "primary", False, False)
    assert plan is None


def test_ladder_with_agy_plans(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("RAT_LADDER", "big")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    eng.probe_runtimes = lambda: (RuntimeStatus("agy-gemini", True, "/x/agy", True, "ready"),)  # type: ignore[method-assign]
    plan = eng._ladder_plan("fix the parser bug", tmp_path, "c1", "k", None, None, "primary", False, False)
    assert plan is not None and plan.lane == "agy-gemini"
