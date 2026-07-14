"""/recall with a query that matches no archived chat recalls nothing (it used to pull in the newest one)."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.session import SessionManager
from rat.store import SessionTurn, WorkspaceStore


def test_recall_without_a_match_adds_nothing(tmp_path: Path, capsys):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    st = store.load_state()
    old = store.create_chat(proj, st, title="auth refactor")
    store.append_turn(proj, SessionTurn.make("claude", "refactor auth", "moved it", "ok"), chat_id=old)
    store.archive_chat(proj, old, st)
    cur = store.create_chat(proj, st, title="current")
    ctx = CommandContext(engine=SimpleNamespace(store=store), sessions=SessionManager(store, st), runtime=None,
                         view=None, console=None, cwd=proj, chat_id=cur)
    dispatch_command("/recall billing-export", ctx)
    assert store.get_session_state(proj, chat_id=cur).facts == {}
    assert "no archived chat matches" in capsys.readouterr().out
    dispatch_command("/recall auth", ctx)
    assert f"archived:{old}" in store.get_session_state(proj, chat_id=cur).facts
