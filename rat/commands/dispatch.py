"""Entry point for every typed line that is not a prompt: `!` shell escapes, then slash commands.

Slash commands live in cmd_session / cmd_changes / cmd_settings, registered via registry.command.
"""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

# Importing the cmd_* modules registers their handlers.
from rat import envfile
from rat.commands import (  # noqa: F401
    cmd_changes, cmd_correct, cmd_env, cmd_projects, cmd_replay, cmd_routing, cmd_session, cmd_settings, find_file,
    pickers,
)
from rat.commands.helpers import run_inline_shell, typed_path
from rat.commands.registry import command_failed, find_async_handler, run_registered
from rat.commands.types import CommandContext, CommandResult
from rat.style import C_ERROR, C_MUTED, C_WARN, RESET


def _run_subshell(cwd: Path) -> None:
    shell = os.environ.get("SHELL") or "/bin/zsh"
    env = {**envfile.child_env(cwd), "RAT_SUBSHELL": "1", "WAKEUP_SUBSHELL": "1"}  # a prompt can show it is rat's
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
            target = Path(typed_path(bang[2:]) or "~").expanduser()  # !cd "my dir" as in a shell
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

    res = run_registered(line, ctx)
    if not res.handled and (_removed(line) or _mistyped(line, ctx.cwd)):
        return CommandResult()
    return res


def _removed(line: str) -> bool:
    """A command RAT no longer has: say what to use instead of sending it to the agent."""
    from rat.commands.table import REMOVED

    word = (line.split(maxsplit=1) or [""])[0].lower()
    if word not in REMOVED:
        return False
    print(f"{C_WARN}  {word} is gone{RESET} {C_MUTED}· {REMOVED[word]}{RESET}")
    return True


# Agent CLIs' own slash commands: a line starting with one goes to the agent as typed, even when it looks
# like a typo of a RAT command (/agents vs /agent, /login vs /log, /bug vs /bg).
_AGENT_COMMANDS = frozenset({
    "/agents", "/add-dir", "/bug", "/config", "/context", "/export", "/hooks", "/ide", "/init", "/login",
    "/logout", "/mcp", "/memory", "/permissions", "/pr_comments", "/resume", "/security-review", "/statusline",
    "/terminal-setup", "/todos", "/upgrade", "/usage", "/vim", "/output-style",
})


_asked_about: str | None = None  # the unknown `/word` that was not sent just now


def _mistyped(line: str, cwd: Path) -> bool:
    """A `/word` that is no command: say so instead of sending it to the agent, which spends a turn of quota on it.
    One that is far from every RAT command may be a skill of the agent: alone on the line it is sent when typed again."""
    global _asked_about
    import difflib

    from rat.commands.registry import registered_names
    from rat.commands.table import ALL_COMMANDS

    word = line.split(maxsplit=1)[0]
    if not word.startswith("/") or word.count("/") != 1 or word.lower() in _AGENT_COMMANDS:
        return False
    if Path(word).exists() or (cwd / word.lstrip("/")).exists():  # "/tmp is full" is a prompt about /tmp
        return False
    names = sorted({n.split()[0] for n in registered_names() | {c for c, _ in ALL_COMMANDS} if n.startswith("/")})
    if word.lower() in names:  # "/history 5" said "unknown command /history · did you mean /history?"
        print(f"{C_WARN}  {word} takes no argument{RESET} {C_MUTED}(type {word} alone · /help {word.lstrip('/')}){RESET}")
        return True
    close = difflib.get_close_matches(word.lower(), names, n=1, cutoff=0.8)
    if not close:
        again, _asked_about = _asked_about == line, None
        if again or line.strip() != word:  # with words behind it, it is a message or a skill at work
            return False
        _asked_about = line
        print(f"{C_WARN}  no command {word} · nothing was sent{RESET} {C_MUTED}(/help all lists them · send it again to pass it to the agent){RESET}")
        return True
    print(f"{C_WARN}  unknown command {word} · did you mean {close[0]}?{RESET} {C_MUTED}(/help all lists them){RESET}")
    return True


async def dispatch_command_async(line: str, ctx: CommandContext) -> CommandResult:
    """The interactive shell's router: a line's inline-picker handler when it has one, else dispatch_command."""
    handler = find_async_handler(line)
    if handler is None:
        return dispatch_command(line, ctx)
    try:
        res = await handler(line, ctx)
    except Exception as exc:  # noqa: BLE001
        return command_failed(line, exc)
    return res if res is not None else CommandResult(handled=False)
