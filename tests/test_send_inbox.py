"""Tests for the cross-process file inbox and `/send` slash command."""
from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

import pytest
from rich.console import Console

from rat import inbox
from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView


@pytest.fixture
def env(tmp_path: Path):
    proj_here = tmp_path / "here"
    proj_other = tmp_path / "tool-lm"
    proj_here.mkdir()
    proj_other.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj_here, "local-1")

    eng.store.add_project(proj_other, sm.state)
    c_main = eng.store.create_chat(proj_other, sm.state, title="Train loop")
    eng.store.append_turn(
        proj_other,
        SessionTurn("2026-12-21T00:05:00+00:00", "agy-gemini", "init", "ok", "ok"),
        chat_id=c_main,
    )
    c_alt = eng.store.create_chat(proj_other, sm.state, title="Eval suite")
    eng.store.append_turn(
        proj_other,
        SessionTurn("2026-12-20T23:00:00+00:00", "claude", "eval", "ok", "ok"),
        chat_id=c_alt,
    )
    return ctx, proj_here, proj_other, c_main, c_alt


def test_inbox_fifo_and_cleanup(env) -> None:
    ctx, _, proj_other, c_main, _ = env
    store = ctx.engine.store
    m1 = inbox.enqueue(store, proj_other, c_main, "first", from_project="here", from_chat="local-1")
    m2 = inbox.enqueue(store, proj_other, c_main, "second")
    assert [m["id"] for m in inbox.list_pending(store, proj_other, c_main)] == [m1["id"], m2["id"]]

    assert inbox.pop_next(store, proj_other, c_main)["prompt"] == "first"
    assert inbox.pop_next(store, proj_other, c_main)["prompt"] == "second"
    assert inbox.pop_next(store, proj_other, c_main) is None
    assert not inbox.inbox_file(store, proj_other, c_main).exists()


def test_send_usage_and_errors(env, capsys) -> None:
    ctx, *_ = env
    assert dispatch_command("/send", ctx).handled is True
    assert "usage: /send" in capsys.readouterr().out

    assert dispatch_command("/send tool-lm", ctx).handled is True
    assert "usage: /send" in capsys.readouterr().out

    assert dispatch_command("/send unknown run tests", ctx).handled is True
    assert "no project matches" in capsys.readouterr().out


def test_send_queues_without_local_mutation(env, capsys) -> None:
    ctx, proj_here, proj_other, c_main, _ = env
    assert dispatch_command("/send tool-lm inspect failures.jsonl", ctx).handled is True
    out = capsys.readouterr().out
    assert "queued" in out and c_main in out
    assert ctx.cwd == proj_here and ctx.chat_id == "local-1"

    pending = inbox.list_pending(ctx.engine.store, proj_other, c_main)
    assert len(pending) == 1
    assert pending[0]["prompt"] == "inspect failures.jsonl"
    assert pending[0]["from_project"] == "here"
    assert pending[0]["from_chat"] == "local-1"


def test_send_chat_flag_and_list(env, capsys) -> None:
    ctx, _, proj_other, c_main, c_alt = env
    dispatch_command("/send tool-lm --chat Eval run full eval", ctx)
    assert "queued" in capsys.readouterr().out
    assert inbox.list_pending(ctx.engine.store, proj_other, c_main) == []
    assert len(inbox.list_pending(ctx.engine.store, proj_other, c_alt)) == 1

    dispatch_command("/send --list tool-lm", ctx)
    out = capsys.readouterr().out
    assert c_alt in out and "run full eval" in out


def test_runtime_delivers_only_idle_registered_targets(env) -> None:
    ctx, _, proj_other, c_main, c_alt = env
    rt = ctx.runtime
    inbox.enqueue(ctx.engine.store, proj_other, c_main, "go main", from_project="here", from_chat="local-1")
    inbox.enqueue(ctx.engine.store, proj_other, c_alt, "go alt")

    # Unregistered targets are left untouched.
    rt.submit = MagicMock()
    assert rt.deliver_inbox_messages() == 0
    rt.submit.assert_not_called()

    # Register both, simulate c_alt running.
    rt.register_inbox_target(proj_other, c_main)
    rt.register_inbox_target(proj_other, c_alt)
    rt.is_running = lambda skey: c_alt in skey  # type: ignore[method-assign]

    assert rt.deliver_inbox_messages() == 1
    rt.submit.assert_called_once()
    args = rt.submit.call_args[0]
    assert args[0] == proj_other.resolve()
    assert args[1] == c_main
    assert "[from here/local-1]\ngo main" == args[2]
    assert len(inbox.list_pending(ctx.engine.store, proj_other, c_alt)) == 1
