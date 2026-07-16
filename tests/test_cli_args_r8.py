"""Slash-command arguments: a bad or missing argument prints usage instead of doing something else."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


def _turns(ctx: CommandContext, n: int) -> None:
    for i in range(n):
        ctx.engine.store.append_turn(ctx.cwd, SessionTurn.make("claude", f"p{i}", f"r{i}", "verified"), chat_id=ctx.chat_id)


def _count(ctx: CommandContext) -> int:
    return len(ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id))


@pytest.mark.parametrize("arg", ["abc", "0", "-2", "1.5"])
def test_rewind_with_a_bad_count_rewinds_nothing(ctx, capsys, arg) -> None:
    _turns(ctx, 3)
    dispatch_command(f"/rewind {arg}", ctx)
    assert _count(ctx) == 3
    assert "usage: /rewind" in capsys.readouterr().out


def test_rewind_counts_still_work(ctx) -> None:
    _turns(ctx, 4)
    dispatch_command("/rewind", ctx)
    assert _count(ctx) == 3
    dispatch_command("/rewind 2", ctx)
    assert _count(ctx) == 1
