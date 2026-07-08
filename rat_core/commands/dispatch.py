"""Entry point for every typed line that is not a prompt: `!` shell escapes, then slash commands.

Slash commands live in cmd_session / cmd_changes / cmd_settings, registered via registry.command.
"""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

# Importing the cmd_* modules registers their handlers.
from rat_core import envfile
from rat_core.commands import cmd_changes, cmd_env, cmd_projects, cmd_routing, cmd_session, cmd_settings, find_file, pickers  # noqa: F401
from rat_core.commands.helpers import run_inline_shell
from rat_core.commands.registry import find_async_handler, run_registered
from rat_core.commands.types import CommandContext, CommandResult
from rat_core.style import C_ERROR, C_MUTED, RESET


def _run_subshell(cwd: Path) -> None:
    shell = os.environ.get("SHELL") or "/bin/zsh"
    env = dict(envfile.child_env(cwd), WAKEUP_SUBSHELL="1")
    print(f"{C_MUTED}  subshell: {shell} in {cwd}  (type `exit` or press Ctrl+D to return){RESET}")
    try:
        subprocess.run([shell, "-i"], cwd=str(cwd), env=env)
    except KeyboardInterrupt:
        pass
    print(f"{C_MUTED}  back in RAT{RESET}")


def dispatch_command(line: str, ctx: CommandContext) -> CommandResult:
    """Handle slash commands and `!` shell escapes. Returns CommandResult(handled=False) for normal prompts."""
    if line in ("!", "/sh", "/shell"):
        _run_subshell(ctx.cwd)
        return CommandResult()

    if line.startswith("!"):
        bang = line[1:].strip()
        if bang == "cd" or bang.startswith("cd "):
            target = Path(bang[2:].strip() or "~").expanduser()
            target = target if target.is_absolute() else ctx.cwd / target
            if target.is_dir():
                os.chdir(target.resolve())
                ctx.cwd = Path.cwd().resolve()
                print(f"{C_MUTED}  cwd: {ctx.cwd}{RESET}")
            else:
                print(f"{C_ERROR}  not a directory: {target}{RESET}")
            return CommandResult()
        run_inline_shell(bang, ctx.cwd)
        return CommandResult()

    return run_registered(line, ctx)


async def dispatch_command_async(line: str, ctx: CommandContext) -> CommandResult:
    """The interactive shell's router: a line's inline-picker handler when it has one, else dispatch_command."""
    handler = find_async_handler(line)
    if handler is None:
        return dispatch_command(line, ctx)
    res = await handler(line, ctx)
    return res if res is not None else CommandResult(handled=False)
