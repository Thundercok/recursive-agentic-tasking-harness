"""Turns older than the prompt window fold into a running summary that replaces their replay."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from agent_p_core.prompting import build_contextual_prompt
from agent_p_core.rolling_summary import SUMMARY_CAP, fold_turns
from agent_p_core.subchat import parent_profile

RECENT_WINDOW = parent_profile().recent_window  # a top-level chat's verbatim window
from agent_p_core.store import SessionTurn


def _turn(i: int) -> SessionTurn:
    return SessionTurn.make(agent="claude", prompt=f"task {i}", response=f"done {i}", verdict="verified")


def test_fold_without_model_appends_one_line_per_turn() -> None:
    text = fold_turns("", [_turn(1), _turn(2)], local_model=None)
    assert "task 1" in text and "task 2" in text and text.count("\n") == 1


def test_fold_is_capped_keeping_whole_lines() -> None:
    aged = [_turn(i) for i in range(400)]
    text = fold_turns("", aged, local_model=None)
    assert len(text) <= SUMMARY_CAP
    assert text.splitlines()[-1] == "- task 399 [verified]"


def test_summary_is_injected_before_recent_turns() -> None:
    recent = [_turn(i) for i in range(RECENT_WINDOW)]
    out = build_contextual_prompt("next", recent, earlier_summary="- old goal [verified]")
    assert out.index("- old goal") < out.index("task 0") < out.index("next")


def test_no_summary_leaves_prompt_unchanged() -> None:
    assert build_contextual_prompt("next", []) == "next"


def test_refresh_folds_only_aged_turns(tmp_path: Path, monkeypatch) -> None:
    from agent_p_core import engine as engine_mod
    from agent_p_core.config import WakeupConfig
    from agent_p_core.engine import WakeupEngine

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    calls: list[int] = []
    monkeypatch.setattr(engine_mod, "fold_turns", lambda prev, aged, local_model=None: calls.append(len(aged)) or "S")
    monkeypatch.setattr(engine_mod.threading, "Thread", _SyncThread)
    for i in range(RECENT_WINDOW + 2):
        eng.store.append_turn(tmp_path, _turn(i), chat_id="c")
    eng._refresh_rolling_summary(tmp_path, "c")
    assert calls == [2]
    assert eng.store.get_rolling_summary(tmp_path, "c") == (2, "S")


class _SyncThread:
    def __init__(self, target, daemon=None) -> None:
        self._t = target

    def start(self) -> None:
        self._t()
