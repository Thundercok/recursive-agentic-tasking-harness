"""Every typed line goes through one router: the interactive shell no longer special-cases picker commands.

Lines with an interactive (async) handler use it in the shell; everywhere else, and for every other line,
the plain registry answers.
"""
from __future__ import annotations

import asyncio
import inspect
from pathlib import Path

import pytest
from rich.console import Console

from agent_p_core.commands import CommandContext, CommandResult
from agent_p_core.commands import pickers
from agent_p_core.commands.dispatch import dispatch_command_async
from agent_p_core.commands.registry import find_async_handler, find_handler
from agent_p_core.config import WakeupConfig
from agent_p_core.engine import WakeupEngine
from agent_p_core.runtime import ExecutionManager
from agent_p_core.session import SessionManager
from agent_p_core.ui import ShellEventView

PICKER_LINES = ["/c", "/chats", "/switch", "/archived", "/p", "/project", "/agent", "/doctor", "/pin", "/pin fix it"]


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


@pytest.mark.parametrize("line", PICKER_LINES)
def test_picker_lines_have_an_interactive_handler_and_a_plain_one(line) -> None:
    assert find_async_handler(line) is not None
    assert find_handler(line) is not None, "non-interactive runs (stdin, tests) still need a plain handler"


def test_lines_with_arguments_keep_their_plain_handler() -> None:
    assert find_async_handler("/agent claude") is None
    assert find_async_handler("/p add") is None


def test_async_router_awaits_the_interactive_handler(ctx, monkeypatch) -> None:
    seen: list = []

    async def fake_switch(c):
        seen.append(c)

    monkeypatch.setattr(pickers, "pick_and_switch_session_async", fake_switch)
    res = asyncio.run(dispatch_command_async("/c", ctx))
    assert res.handled and seen == [ctx]


def test_pin_hands_back_a_ready_prompt(ctx, monkeypatch) -> None:
    async def fake_pin(c, raw, **_kw):
        return f"[pinned] {raw}"

    monkeypatch.setattr(pickers, "pin_prompt_slices_async", fake_pin)
    res = asyncio.run(dispatch_command_async("/pin fix it", ctx))
    assert res.ready_prompt == "[pinned] fix it" and res.inline_prompt is None


def test_async_router_falls_back_to_the_plain_registry(ctx) -> None:
    res = asyncio.run(dispatch_command_async("/env", ctx))
    assert isinstance(res, CommandResult) and res.handled
    assert asyncio.run(dispatch_command_async("hello agent", ctx)).handled is False


def test_shell_has_no_picker_intercepts() -> None:
    from agent_p_core import shell

    src = inspect.getsource(shell._run_interactive)
    for picker in ("pick_and_switch_session_async", "pick_archived_chat_async", "pick_project_async",
                   "pick_agent_or_setting_async", "run_doctor_async"):
        assert picker not in src
    assert 'line == "/pin"' not in src and '"/archived"' not in src and '"/doctor"' not in src
