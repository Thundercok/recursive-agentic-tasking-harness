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
    import asyncio

    async def fake_select(*a, **k):  # ^O's inline list (the fzf switcher it replaced is gone)
        return session_key(proj, other), "ctrl-x"

    monkeypatch.setattr(pickers, "inline_select_async", fake_select)
    asyncio.run(pickers.pick_and_switch_session_async(ctx))
    assert [c.chat_id for c in eng.store.list_archived_chats(proj)] == [other]
    assert sm.unread_count() == 0


def test_an_unread_failed_turn_is_not_shown_with_a_green_tick(tmp_path: Path) -> None:
    import re

    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    view = ShellEventView(eng, sm, rt)
    eng.store.append_turn(proj, SessionTurn.make("claude", "fix it", "it crashed", "rejected"), chat_id="c1")
    sm.mark_unread(proj, "c1", True)  # e.g. after a restart: the finished event is gone, the flag is not
    out: list[str] = []
    view.enter_session(proj, "c1", out.append)
    text = re.sub(r"\x1b\[[0-9;]*m", "", "\n".join(out))
    assert "✓ claude" not in text and "✕ claude" in text
