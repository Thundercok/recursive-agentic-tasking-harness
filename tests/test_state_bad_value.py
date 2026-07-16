"""One bad value in wakeup_state.json drops that value, not the whole state (pins, chats, resumable threads)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.store import WorkspaceStore


@pytest.mark.parametrize("bad", [
    {"diet_stats": {"lean_saved_tokens": None, "ok": 5}},
    {"conversation_turn_counts": {"p:c:claude": "x", "p:c:agy": 3}},
    {"diet_stats": {"a": "12"}, "unread_sessions": "c-1"},
])
def test_bad_value_keeps_the_rest(tmp_path: Path, bad: dict):
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    cfg.state_file.parent.mkdir(parents=True)
    good = {"pinned_agent": "claude", "conversation_ids": {"p:c:claude": "abc"}, "active_chats": {"p": "c-1"}}
    cfg.state_file.write_text(json.dumps({**good, **bad}), encoding="utf-8")
    st = WorkspaceStore(cfg).load_state()
    assert st.pinned_agent == "claude"
    assert st.conversation_ids == {"p:c:claude": "abc"}
    assert st.active_chats == {"p": "c-1"}
    assert cfg.state_file.is_file()


def test_good_numbers_survive(tmp_path: Path):
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    cfg.state_file.parent.mkdir(parents=True)
    cfg.state_file.write_text(json.dumps({
        "diet_stats": {"lean_saved_tokens": None, "ok": 5},
        "conversation_turn_counts": {"p:c:claude": "x", "p:c:agy": 3},
    }), encoding="utf-8")
    st = WorkspaceStore(cfg).load_state()
    assert st.diet_stats == {"ok": 5}
    assert st.conversation_turn_counts == {"p:c:agy": 3}
