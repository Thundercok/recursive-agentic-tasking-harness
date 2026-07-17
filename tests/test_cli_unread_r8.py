"""Archiving a chat with an unread reply clears the dock's "new reply" note: ^O cannot show that chat any more."""
from __future__ import annotations

from pathlib import Path

from rich.console import Console

from rat.commands import CommandContext, pickers
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager, session_key
from rat.store import SessionTurn
from rat.ui import ShellEventView


def test_archiving_an_unread_chat_from_the_switcher_clears_unread(tmp_path: Path, monkeypatch) -> None:
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj, "c1")
    other = eng.store.create_chat(proj, sm.state)
    eng.store.append_turn(proj, SessionTurn.make("claude", "bg job", "done", "verified"), chat_id=other)
    eng.store.set_active_chat(proj, "c1", sm.state)
    sm.mark_unread(proj, other, True)
    monkeypatch.setattr(pickers, "_fzf_pick", lambda *a, **k: (session_key(proj, other), "ctrl-x"))
    pickers.pick_and_switch_session(ctx)
    assert [c.chat_id for c in eng.store.list_archived_chats(proj)] == [other]
    assert sm.unread_count() == 0
