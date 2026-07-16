"""Commands the shell's own messages point to exist, and help lists them."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from rat.commands import SLASH_COMMANDS, CommandContext, dispatch_command
from rat.commands.registry import find_handler
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


@pytest.mark.parametrize("line", ["/replay", "/replay 2 diff", "/bench a,b fix it"])
def test_replay_and_bench_are_commands(line) -> None:
    assert find_handler(line) is not None


def test_replay_answers_instead_of_going_to_the_agent(ctx, capsys) -> None:
    assert dispatch_command("/replay", ctx).handled
    assert "nothing to replay" in capsys.readouterr().out


def test_help_lists_replay_and_bench() -> None:
    names = {n for n, _ in SLASH_COMMANDS}
    assert {"/replay", "/bench"} <= names


def test_cancel_stops_the_running_turn(ctx, capsys, monkeypatch) -> None:
    from rat.session import session_key

    stopped: list[str] = []
    monkeypatch.setattr(ctx.runtime, "is_running", lambda k: True)
    monkeypatch.setattr(ctx.runtime, "cancel_session", lambda k, join_timeout=1.5: stopped.append(k) or True)
    res = dispatch_command("/cancel", ctx)
    assert res.handled and stopped == [session_key(ctx.cwd, ctx.chat_id)]
    assert "stopped" in capsys.readouterr().out


def test_cancel_with_nothing_running_says_so(ctx, capsys) -> None:
    assert dispatch_command("/cancel", ctx).handled
    assert "nothing is running" in capsys.readouterr().out


def test_help_lists_cancel() -> None:
    assert "/cancel" in {n for n, _ in SLASH_COMMANDS}
