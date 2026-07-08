"""Slash-command registry: routing rules and agreement with the /help table."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from agent_p_core.commands import SLASH_COMMANDS, CommandContext, dispatch_command
from agent_p_core.commands.registry import find_handler, registered_names
from agent_p_core.config import WakeupConfig
from agent_p_core.engine import WakeupEngine
from agent_p_core.runtime import ExecutionManager
from agent_p_core.session import SessionManager
from agent_p_core.ui import ShellEventView

# Listed in /help but answered outside the registry, or sub-forms of a registered command.
_HANDLED_ELSEWHERE = {"/sh", "/p add", "/p rm"}


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


def test_every_help_entry_has_a_handler() -> None:
    advertised = {name for name, _ in SLASH_COMMANDS} - _HANDLED_ELSEWHERE
    assert advertised - registered_names() == set()


def test_exact_commands_ignore_trailing_args() -> None:
    assert find_handler("/diff") is not None
    assert find_handler("/diff please") is None  # sent to the agent as a prompt, as before


def test_bare_arg_commands_print_usage_not_a_prompt(ctx: CommandContext, capsys) -> None:
    assert find_handler("/rename new title") is not None
    assert dispatch_command("/rename", ctx).handled is True  # bare: usage, never sent to the agent
    assert "usage: /rename" in capsys.readouterr().out


def test_unknown_lines_are_prompts(ctx: CommandContext) -> None:
    assert dispatch_command("fix the login bug", ctx).handled is False
    assert dispatch_command("/nosuchcommand", ctx).handled is False


@pytest.mark.parametrize("mode", ["build", "plan", "architect", "ask"])
def test_mode_shortcut_switches_mode(ctx: CommandContext, mode: str) -> None:
    res = dispatch_command(f"/{mode}", ctx)
    assert res.handled and res.inline_prompt is None
    assert ctx.sessions.get_config(ctx.cwd, ctx.chat_id).mode == mode


def test_mode_shortcut_with_prompt_switches_then_submits(ctx: CommandContext) -> None:
    res = dispatch_command("/plan  how should auth work?", ctx)
    assert res.inline_prompt == "how should auth work?"
    assert ctx.sessions.get_config(ctx.cwd, ctx.chat_id).mode == "plan"
