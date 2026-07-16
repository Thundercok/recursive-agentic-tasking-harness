"""A /rewind past turns the rolling summary covers drops that summary, so undone turns don't come back as context
and the turns that replace them get summarized."""
from __future__ import annotations

from pathlib import Path

from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


def _store(tmp_path: Path) -> WorkspaceStore:
    st = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    for i in range(20):
        st.append_turn(tmp_path, SessionTurn.make("claude", f"old {i}", "r", "verified"), chat_id="c")
    st.set_rolling_summary(tmp_path, "c", 12, "covers old 0..11")
    return st


def test_rewind_into_summarized_turns_drops_the_summary(tmp_path: Path):
    st = _store(tmp_path)
    st.pop_turns(tmp_path, 10, chat_id="c")
    assert st.get_rolling_summary(tmp_path, "c") == (0, "")


def test_rewind_of_recent_turns_keeps_the_summary(tmp_path: Path):
    st = _store(tmp_path)
    st.pop_turns(tmp_path, 3, chat_id="c")
    assert st.get_rolling_summary(tmp_path, "c") == (12, "covers old 0..11")
