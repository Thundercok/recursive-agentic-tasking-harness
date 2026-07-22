"""Tests for the read-only /observe slash command."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.ledger import StateEvent, replay_ledger
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView


@pytest.fixture
def env(tmp_path: Path):
    proj_here = tmp_path / "here"
    proj_other = tmp_path / "tiny-lm"
    proj_here.mkdir()
    proj_other.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj_here, "local-1")

    # Register other project and seed two chats.
    eng.store.add_project(proj_other, sm.state)
    c_main = eng.store.create_chat(proj_other, sm.state, title="Train loop")
    eng.store.append_turn(
        proj_other,
        SessionTurn("2026-12-21T00:00:00+00:00", "agy-gemini", "init model", "created decoder", "ok"),
        chat_id=c_main,
    )
    eng.store.append_turn(
        proj_other,
        SessionTurn("2026-12-21T00:05:00+00:00", "agy-gemini", "add loss", "val loss 1.2", "ok"),
        chat_id=c_main,
    )
    eng.store.append_ledger_events(
        proj_other,
        [StateEvent(1, "task_open", "tokenizer", "Build char tokenizer", "user")],
        chat_id=c_main,
    )
    c_alt = eng.store.create_chat(proj_other, sm.state, title="Eval suite")
    eng.store.append_turn(
        proj_other,
        SessionTurn("2026-12-20T23:00:00+00:00", "claude", "write tests", "5 cases passing", "ok"),
        chat_id=c_alt,
    )
    return ctx, proj_here, proj_other, c_main, c_alt


def test_observe_usage_and_missing_project(env, capsys) -> None:
    ctx, *_ = env
    assert dispatch_command("/observe", ctx).handled is True
    assert "usage: /observe" in capsys.readouterr().out

    assert dispatch_command("/observe nope", ctx).handled is True
    assert "no project matches" in capsys.readouterr().out


def test_observe_snapshot_is_read_only(env, capsys) -> None:
    ctx, proj_here, proj_other, c_main, _ = env
    before_here = len(ctx.engine.store.load_ledger(proj_here, chat_id=ctx.chat_id))
    before_other_turns = ctx.engine.store.turn_count(proj_other, chat_id=c_main)

    res = dispatch_command("/observe tiny-lm", ctx)
    out = capsys.readouterr().out
    assert res.handled is True
    assert ctx.cwd == proj_here
    assert ctx.chat_id == "local-1"
    assert f"tiny-lm/Train loop" in out
    assert "tokenizer" in out
    assert "val loss 1.2" in out
    assert "other chat(s)" in out

    # No ledger mutation without --sync.
    after_here = len(ctx.engine.store.load_ledger(proj_here, chat_id=ctx.chat_id))
    assert after_here == before_here
    assert ctx.engine.store.turn_count(proj_other, chat_id=c_main) == before_other_turns


def test_observe_picks_chat_and_limits_turns(env, capsys) -> None:
    ctx, *_ = env
    dispatch_command("/observe -n 1 tiny-lm Train", ctx)
    out = capsys.readouterr().out
    assert "add loss" in out
    assert "init model" not in out

    dispatch_command("/observe tiny-lm Eval", ctx)
    out = capsys.readouterr().out
    assert "Eval suite" in out
    assert "5 cases passing" in out


def test_observe_unmatched_chat_lists_choices(env, capsys) -> None:
    ctx, _, _, c_main, c_alt = env
    dispatch_command("/observe tiny-lm missing", ctx)
    out = capsys.readouterr().out
    assert "no chat matches" in out
    assert c_main in out and c_alt in out


def test_observe_sync_writes_only_local_ledger(env, capsys) -> None:
    ctx, proj_here, proj_other, c_main, _ = env
    other_before = len(ctx.engine.store.load_ledger(proj_other, chat_id=c_main))

    dispatch_command("/observe --sync tiny-lm", ctx)
    out = capsys.readouterr().out
    assert f"observe:tiny-lm:{c_main}" in out

    local_ledger = replay_ledger(ctx.engine.store.load_ledger(proj_here, chat_id=ctx.chat_id))
    key = f"observe:tiny-lm:{c_main}"
    assert key in local_ledger.facts
    assert "tiny-lm/" in local_ledger.facts[key]
    assert "val loss 1.2" in local_ledger.facts[key]
    assert len(ctx.engine.store.load_ledger(proj_other, chat_id=c_main)) == other_before
