"""/- (and Ctrl-^) jumps back to the previous chat, like `cd -`."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from agent_p_core.commands.cmd_session import _cmd_last, note_session
from agent_p_core.config import WakeupConfig
from agent_p_core.store import WakeupState, WorkspaceStore


def _ctx(tmp_path: Path, proj: Path, chat: str):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    entered: list = []
    return SimpleNamespace(
        engine=SimpleNamespace(store=store), sessions=SimpleNamespace(state=WakeupState()),
        view=SimpleNamespace(enter_session=lambda p, c, _pr: entered.append((p, c))),
        cwd=proj, chat_id=chat, seen_session=None, prev_session=None, entered=entered,
    )


def test_toggles_between_two_chats(tmp_path, monkeypatch):
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    monkeypatch.chdir(proj)
    ctx = _ctx(tmp_path, proj, "c-a")
    note_session(ctx)
    ctx.chat_id = "c-b"  # user switched with ^O
    note_session(ctx)
    _cmd_last("/-", ctx)
    assert ctx.chat_id == "c-a"
    note_session(ctx)
    _cmd_last("/-", ctx)
    assert ctx.chat_id == "c-b"


def test_fresh_start_falls_back_to_latest_other_chat(tmp_path, monkeypatch):
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    monkeypatch.chdir(proj)
    ctx = _ctx(tmp_path, proj, "c-a")
    ctx.engine.store.ensure_chat(proj, "c-a", "one")
    ctx.engine.store.ensure_chat(proj, "c-z", "two")
    note_session(ctx)
    _cmd_last("/-", ctx)
    assert ctx.chat_id == "c-z"


def test_no_previous_chat(tmp_path, monkeypatch, capsys):
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    ctx = _ctx(tmp_path, proj, "c-a")
    _cmd_last("/-", ctx)
    assert ctx.chat_id == "c-a" and "no previous chat" in capsys.readouterr().out
