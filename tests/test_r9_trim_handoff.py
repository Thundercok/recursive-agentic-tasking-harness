"""/trim and /handoff on an empty or freshly trimmed chat: no fake turn, no invented token counts, no double-counted
savings, and a handoff of nothing is refused instead of opening an empty 'handoff:' chat."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.store import SessionTurn


def _eng(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    return eng, proj, eng.store.load_state()


def test_trim_empty_chat_changes_nothing(tmp_path: Path):
    eng, proj, st = _eng(tmp_path)
    cid = eng.store.create_chat(proj, st, title="x")
    assert eng.trim_chat(proj, cid, st) == (0, 0)
    assert eng.store.load_turns(proj, chat_id=cid) == []


def test_second_trim_counts_nothing_again(tmp_path: Path):
    eng, proj, st = _eng(tmp_path)
    cid = eng.store.create_chat(proj, st, title="x")
    for _ in range(2):
        eng.store.append_turn(proj, SessionTurn.make("claude", "p" * 4000, "r" * 40000, "verified"), chat_id=cid)
    before, after = eng.trim_chat(proj, cid, st)
    assert before > 20000 and after < before
    saved_once = st.diet_stats["handoff_saved_tokens"]
    assert eng.trim_chat(proj, cid, st) == (after, after)
    assert st.diet_stats["handoff_saved_tokens"] == saved_once
    assert len(eng.store.load_turns(proj, chat_id=cid)) == 3


def test_handoff_of_empty_chat_is_refused(tmp_path: Path):
    eng, proj, st = _eng(tmp_path)
    cid = eng.store.create_chat(proj, st, title="x")
    n_chats = len(eng.store.list_chats(proj)) if hasattr(eng.store, "list_chats") else None
    with pytest.raises(ValueError, match="nothing to hand off"):
        eng.run_handoff(proj, cid, st, use_ollama=False)
    if n_chats is not None:
        assert len(eng.store.list_chats(proj)) == n_chats
