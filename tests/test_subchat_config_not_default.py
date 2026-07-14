"""/sub and /brainstorm set their own chat's config only: later new chats keep the user's settings."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.session import SessionConfig, SessionManager
from rat.store import WorkspaceStore


def test_sub_and_brainstorm_leave_new_chat_defaults(tmp_path: Path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    st = store.load_state()
    sm = SessionManager(store, st)
    main = store.create_chat(proj, st, title="main")
    sm.set_config(proj, main, SessionConfig("claude", None, "build", "high"))
    ctx = CommandContext(engine=SimpleNamespace(store=store), sessions=sm,
                         runtime=SimpleNamespace(submit=lambda *a, **k: ("started", None, [])),
                         view=SimpleNamespace(enter_session=lambda *a, **k: None), console=None, cwd=proj, chat_id=main)
    dispatch_command("/sub grep for TODOs", ctx)
    dispatch_command("/brainstorm naming ideas", ctx)
    assert sm.get_config(proj, ctx.chat_id).mode == "architect"
    dispatch_command("/brainstorm back", ctx)
    fresh = sm.get_config(proj, "c-fresh")
    assert (fresh.agent, fresh.mode, fresh.effort) == ("claude", "build", "high")
