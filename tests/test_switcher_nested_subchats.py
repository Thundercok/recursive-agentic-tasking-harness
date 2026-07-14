"""A /sub started inside a /brainstorm chat (grandchild) still shows in the chat switcher."""
from __future__ import annotations

from pathlib import Path

from rat import subchat
from rat.config import WakeupConfig
from rat.session import SessionManager
from rat.store import SessionTurn, WakeupState, WorkspaceStore


def test_grandchild_subchat_listed_under_its_parent(tmp_path: Path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    store.append_turn(proj, SessionTurn.make("claude", "q", "a", "ok"), chat_id="c-main")
    b = subchat.create_brainstorm_chat(store, proj, "c-main", "ideas")
    store.ensure_chat(proj, b, "ideas")
    s = subchat.create_subchat(store, proj, b, "look up X")
    store.ensure_chat(proj, s, "look up X")
    order = [x.chat_id for x in SessionManager(store, WakeupState()).list_all_sessions(proj)]
    assert order == ["c-main", b, s]
