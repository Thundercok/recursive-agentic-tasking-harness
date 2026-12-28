"""/search and /recall reach the chats the user had in Claude Code and Antigravity, not only RAT's own."""
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import app_chats, claude_log
from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.pastes import collapse
from rat.session import SessionManager
from rat.store import SessionTurn, WorkspaceStore

SID = "442a2c91-b401-4421-ae64-29d2449f0a36"


def _typed(text: str, **extra) -> dict:
    return {"type": "user", "turnOrigin": "human", "message": {"role": "user", "content": text},
            "timestamp": "2026-12-27T10:00:00Z", **extra}


def _said(text: str) -> dict:
    return {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}, "timestamp": "2026-12-27T10:01:00Z"}


@pytest.fixture
def home(tmp_path: Path, monkeypatch) -> Path:
    monkeypatch.setattr(claude_log, "claude_home", lambda: tmp_path / "claude")
    return tmp_path / "claude"


def _write(home: Path, folder: Path, rows: list[dict], sid: str = SID) -> None:
    fp = home / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(folder)) / f"{sid}.jsonl"
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text("".join(json.dumps(r, separators=(",", ":"), ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")


CHAT = [
    {"type": "custom-title", "customTitle": "Fix the zebra parser"},
    _typed("<system-reminder>\nnoise\n</system-reminder>\nthe zebra parser drops the last stripe"),
    _said("Looking."), _said("Fixed in zebra.py: the loop stopped one early."),
    {"type": "user", "message": {"content": [{"type": "tool_result", "content": "x"}]}},
    _typed("<task-notification>done</task-notification>", turnOrigin="task_notification"),
    _typed("push"), _said("Pushed."),
]


def _ctx(tmp_path: Path) -> CommandContext:
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = (tmp_path / "Git hub" / "my_app").resolve()
    proj.mkdir(parents=True)
    st = store.load_state()
    return CommandContext(engine=SimpleNamespace(store=store, cfg=store.cfg), sessions=SessionManager(store, st), runtime=None,
                          view=None, console=None, cwd=proj, chat_id=store.create_chat(proj, st, title="current"))


def test_a_chat_is_what_was_typed_and_answered(tmp_path: Path, home: Path) -> None:
    ctx = _ctx(tmp_path)
    _write(home, ctx.cwd, CHAT)
    chat, = app_chats.chats_of(ctx.cwd)
    assert (chat.title, chat.chat_id) == ("Fix the zebra parser", SID[:8])
    assert [(x.prompt, x.answer) for x in chat.turns] == [
        ("the zebra parser drops the last stripe", "Fixed in zebra.py: the loop stopped one early."), ("push", "Pushed.")]


def test_worktrees_count_other_projects_and_rats_own_runs_do_not(tmp_path: Path, home: Path) -> None:
    ctx = _ctx(tmp_path)
    _write(home, ctx.cwd / ".claude" / "worktrees" / "x", CHAT, sid="aaaaaaaa-1")
    _write(home, ctx.cwd.with_name("my_app2"), CHAT, sid="bbbbbbbb-1")
    _write(home, ctx.cwd, [_typed("[REPLY STYLE: x]", turnOrigin="sdk"), _said("ok")], sid="cccccccc-1")
    assert [c.chat_id for c in app_chats.chats_of(ctx.cwd)] == ["aaaaaaaa"]


def test_search_finds_it_and_says_where_it_was(tmp_path: Path, home: Path, capsys) -> None:
    ctx = _ctx(tmp_path)
    _write(home, ctx.cwd, CHAT)
    dispatch_command("/search stripe", ctx)
    out = capsys.readouterr().out
    assert "Fix the zebra parser" in out and "Claude Code" in out and SID[:8] in out
    assert f"/recall {SID[:8]}" in out and "/c <chat id>" not in out


def test_recall_puts_the_chat_in_the_next_prompt(tmp_path: Path, home: Path, capsys) -> None:
    ctx = _ctx(tmp_path)
    key = "sk-ant-api03-" + "a1B2" * 24
    _write(home, ctx.cwd, [*CHAT, _typed(f"the key is {key}"), _said("Noted.")])
    for words in (SID[:8], "zebra parser", "last stripe"):
        ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, "")
        dispatch_command(f"/recall {words}", ctx)
        ref = ctx.sessions.get_draft(ctx.cwd, ctx.chat_id)
        assert ref.startswith("@") and ref.endswith(" "), words
    from rat.token_diet_surgical import expand_surgical_attachments

    sent = expand_surgical_attachments(ref + "go on from here", ctx.cwd).expanded_prompt
    assert "the loop stopped one early" in sent and "go on from here" in sent
    assert key not in sent
    assert collapse(ref + "go on") == "[recalled chat] go on"
    assert "Fix the zebra parser" in capsys.readouterr().out


def test_recall_of_an_archived_rat_chat_brings_more_than_its_title(tmp_path: Path, home: Path) -> None:
    ctx = _ctx(tmp_path)
    store, st = ctx.engine.store, ctx.sessions.state
    old = store.create_chat(ctx.cwd, st, title="auth refactor")
    store.append_turn(ctx.cwd, SessionTurn.make("claude", "refactor auth", "moved it. " * 30 + "The token check is last.", "ok"), chat_id=old)
    store.archive_chat(ctx.cwd, old, st)
    dispatch_command("/recall auth", ctx)
    path = Path(ctx.sessions.get_draft(ctx.cwd, ctx.chat_id).strip()[1:].replace("\\ ", " "))
    assert "The token check is last." in path.read_text(encoding="utf-8")


def test_a_recall_under_the_home_folder_is_shown_short(tmp_path: Path, home: Path, monkeypatch) -> None:
    monkeypatch.setenv("HOME", str(tmp_path.resolve()))
    ctx = _ctx(tmp_path)
    _write(home, ctx.cwd, CHAT)
    ctx.engine.store.cfg.state_dir.mkdir(parents=True, exist_ok=True)
    dispatch_command("/recall zebra", ctx)
    assert ctx.sessions.get_draft(ctx.cwd, ctx.chat_id).startswith("@~/")


def test_recall_keeps_what_was_already_typed(tmp_path: Path, home: Path) -> None:
    ctx = _ctx(tmp_path)
    _write(home, ctx.cwd, CHAT)
    ctx.sessions.set_draft(ctx.cwd, ctx.chat_id, "now do the same for")
    dispatch_command("/recall zebra", ctx)
    draft = ctx.sessions.get_draft(ctx.cwd, ctx.chat_id)
    assert draft.startswith("now do the same for @")


AID = "5891b61b-2f64-4a53-9f0f-5bd9a3f2a001"


def _antigravity(tmp_path: Path, monkeypatch, workspace: Path, rows: list[dict], *, cid: str = AID, title: str = "Tame the giraffe") -> Path:
    base = tmp_path / "agy"
    monkeypatch.setattr(app_chats, "antigravity_home", lambda: base)
    log = base / "brain" / cid / ".system_generated" / "logs" / "transcript.jsonl"
    log.parent.mkdir(parents=True)
    log.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    with sqlite3.connect(base / "conversation_summaries.db") as db:
        db.execute("create table if not exists conversation_summaries (conversation_id text, title text, preview text, workspace_uris text)")
        db.execute("insert into conversation_summaries values (?,?,?,?)", (cid, title, "a preview", json.dumps([workspace.as_uri()])))
    return base


def _agy(kind: str, content: str) -> dict:
    return {"type": kind, "source": "MODEL", "created_at": "2026-12-27T10:00:00Z", "content": content}


AGY = [
    _agy("USER_INPUT", "<USER_REQUEST>\nthe giraffe is too tall\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>"),
    _agy("PLANNER_RESPONSE", "Measuring."), _agy("GENERIC", "tool output spam"), {"type": "PLANNER_RESPONSE", "tool_calls": []},
    _agy("PLANNER_RESPONSE", "Shortened the neck in giraffe.py."),
]


def test_an_antigravity_chat_is_found_searched_and_recalled(tmp_path: Path, home: Path, monkeypatch, capsys) -> None:
    ctx = _ctx(tmp_path)  # its folder has a space in the name, which the database writes as %20
    _antigravity(tmp_path, monkeypatch, ctx.cwd, AGY)
    _write(home, ctx.cwd, CHAT)
    assert {(c.source, c.title) for c in app_chats.chats_of(ctx.cwd)} == {
        ("antigravity", "Tame the giraffe"), ("claude", "Fix the zebra parser")}
    chat = app_chats.find_chat(ctx.cwd, "giraffe")
    assert [(x.prompt, x.answer) for x in chat.turns] == [("the giraffe is too tall", "Shortened the neck in giraffe.py.")]

    dispatch_command("/search neck", ctx)
    out = capsys.readouterr().out
    assert "Tame the giraffe" in out and "Antigravity · turn 1" in out and f"/recall {AID[:8]} pulls that Antigravity chat" in out
    dispatch_command(f"/recall {AID[:8]}", ctx)
    kept = ctx.engine.store.cfg.state_dir / "recalled" / f"{AID[:8]}.md"
    assert "EARLIER ANTIGRAVITY CHAT" in kept.read_text() and "tool output spam" not in kept.read_text()


def test_antigravity_chats_of_other_projects_and_helpers_stay_out(tmp_path: Path, home: Path, monkeypatch) -> None:
    ctx = _ctx(tmp_path)
    _antigravity(tmp_path, monkeypatch, ctx.cwd.with_name("my_app2"), AGY)
    _antigravity(tmp_path, monkeypatch, ctx.cwd, [_agy("PLANNER_RESPONSE", "a helper nobody typed to")], cid="helper-1")
    _antigravity(tmp_path, monkeypatch, ctx.cwd / ".claude" / "worktrees" / "x", AGY, cid="worktree-1", title="")
    assert [(c.chat_id, c.title) for c in app_chats.chats_of(ctx.cwd)] == [("worktree", "a preview")]


def test_a_damaged_antigravity_database_only_loses_its_own_chats(tmp_path: Path, home: Path, monkeypatch) -> None:
    ctx = _ctx(tmp_path)
    base = _antigravity(tmp_path, monkeypatch, ctx.cwd, AGY)
    _write(home, ctx.cwd, CHAT)
    (base / "conversation_summaries.db").write_bytes(b"not a database")
    assert [c.source for c in app_chats.chats_of(ctx.cwd)] == ["claude"]


def test_one_long_chat_does_not_fill_the_results(tmp_path: Path, home: Path) -> None:
    from rat.search import search_history

    ctx = _ctx(tmp_path)
    _write(home, ctx.cwd, [row for i in range(12) for row in (_typed(f"stripe stripe {i}"), _said("ok"))], sid="aaaaaaaa-1")
    _write(home, ctx.cwd, CHAT, sid="bbbbbbbb-1")
    hits = search_history(ctx.engine.store, ctx.cwd, "stripe", limit=5)
    assert sorted(h.chat_id for h in hits) == ["aaaaaaaa", "aaaaaaaa", "bbbbbbbb"]
