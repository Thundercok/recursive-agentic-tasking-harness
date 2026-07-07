"""Entry point for every typed line that is not a prompt: `!` shell escapes, then slash commands.

Slash commands live in cmd_session / cmd_changes / cmd_settings, registered via registry.command.
"""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

# Importing the cmd_* modules registers their handlers.
from rat_core.commands import cmd_changes, cmd_session, cmd_settings  # noqa: F401
from rat_core.commands.registry import run_registered
from rat_core.commands.types import CommandContext, CommandResult


def _run_inline_shell(cmd_str: str, cwd: Path) -> None:
    if not cmd_str:
        return
    print(f"\n  \033[38;5;245m$ {cmd_str}\033[0m")
    try:
        proc = subprocess.run(cmd_str, cwd=str(cwd), shell=True)
        if proc.returncode != 0:
            print(f"\033[33m  exit={proc.returncode}\033[0m")
    except KeyboardInterrupt:
        print("\n\033[33m  ✕ cancelled shell command\033[0m")


def _run_subshell(cwd: Path) -> None:
    shell = os.environ.get("SHELL") or "/bin/zsh"
    env = dict(os.environ, WAKEUP_SUBSHELL="1")
    print(f"\033[2m  subshell: {shell} in {cwd}  (type `exit` or press Ctrl+D to return)\033[0m")
    try:
        subprocess.run([shell, "-i"], cwd=str(cwd), env=env)
    except KeyboardInterrupt:
        pass
    print("\033[2m  back in wakeup\033[0m")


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
                print(f"\033[2m  cwd: {ctx.cwd}\033[0m")
            else:
                print(f"\033[31m  not a directory: {target}\033[0m")
            return CommandResult()
        _run_inline_shell(bang, ctx.cwd)
        return CommandResult()

    return run_registered(line, ctx)
