"""A chat just made with a title lists first, not below every chat that already has turns."""
from __future__ import annotations

from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


def test_new_titled_chat_lists_first(tmp_path):
    proj = tmp_path / "p"
    proj.mkdir()
    s = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "s"))
    st = s.load_state()
    old = s.create_chat(proj, st)
    turn = SessionTurn.make("claude", "old work", "r", "verified")
    turn.timestamp = "2026-01-01T00:00:00+00:00"
    s.append_turn(proj, turn, chat_id=old)
    new = s.create_chat(proj, st, title="fresh plan")
    chats = s.list_chats(proj)
    assert chats[0].chat_id == new and chats[0].title == "fresh plan" and chats[0].turns == 0
