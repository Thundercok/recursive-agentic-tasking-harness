"""Slash commands: the project's .env (/env) and acting on the last reply (/do), without leaving rat.

/do covers keys to set, commands to run, files to open in $EDITOR and links to open.

Secret values are read with a hidden prompt and go only to <project>/.env. They are never printed, and never
typed on the input line, since that line is saved to the prompt history file.
"""
from __future__ import annotations

import os
import shlex
import subprocess
import webbrowser
from getpass import getpass

from rat_core import envfile
from rat_core.commands.helpers import run_inline_shell
from rat_core.commands.open_file import run_open
from rat_core.commands.registry import command
from rat_core.commands.types import CommandContext, CommandResult
from rat_core.quick_actions import Action, extract_actions
from rat_core.store import project_slug
from rat_core.style import C_ACCENT, C_MUTED, C_OK, C_WARN, RESET

_ENV_USAGE = "/env · /env set KEY · /env rm KEY · /env edit"


def _env_changed(ctx: CommandContext) -> None:
    """Keep .env out of git, and restart warm agents so the next turn sees the new keys."""
    if envfile.ensure_ignored(ctx.cwd):
        print(f"{C_MUTED}  added .env to .gitignore{RESET}")
    ctx.engine.warm_pool.close_project(project_slug(ctx.cwd))


def _set_hidden(ctx: CommandContext, key: str) -> None:
    try:
        value = getpass(f"  {key} (hidden, Enter to cancel): ")
    except (EOFError, KeyboardInterrupt):
        value = ""
    if not value:
        print(f"{C_MUTED}  cancelled{RESET}")
        return
    try:
        envfile.set_key(ctx.cwd, key, value)
    except ValueError as exc:
        print(f"{C_WARN}  {exc}{RESET}")
        return
    print(f"  {C_OK}✓{RESET} {key} saved to .env {C_MUTED}(next turn uses it){RESET}")
    _env_changed(ctx)


def _list_env(ctx: CommandContext) -> None:
    keys = envfile.read(ctx.cwd)
    if not keys:
        print(f"{C_MUTED}  no .env in this project · {_ENV_USAGE}{RESET}")
        return
    print(f"{C_MUTED}  .env · values hidden{RESET}")
    for k, v in keys.items():
        print(f"  {C_ACCENT}{k}{RESET} {C_MUTED}{'set' if v else 'empty'}{RESET}")


@command("/env", args=("/env",))
def _cmd_env(line: str, ctx: CommandContext) -> CommandResult | None:
    words = line.split(maxsplit=2)[1:]
    sub = words[0] if words else ""
    arg = words[1].strip() if len(words) > 1 else ""
    if not sub:
        _list_env(ctx)
    elif sub == "set" and arg:
        if "=" in arg:
            key = arg.split("=", 1)[0].strip()
            print(f"{C_WARN}  not saved: a value typed here lands in the prompt history.{RESET}")
            print(f"{C_MUTED}  use /env set {key} and type it at the hidden prompt.{RESET}")
        else:
            _set_hidden(ctx, arg)
    elif sub == "rm" and arg:
        if envfile.remove_key(ctx.cwd, arg):
            print(f"  {C_OK}✓{RESET} {arg} removed from .env")
            _env_changed(ctx)
        else:
            print(f"{C_MUTED}  {arg} not in .env{RESET}")
    elif sub == "edit":
        fp = envfile.env_path(ctx.cwd)
        fp.touch(mode=0o600, exist_ok=True)
        editor = os.environ.get("VISUAL") or os.environ.get("EDITOR") or "nano"
        subprocess.run([*shlex.split(editor), str(fp)], check=False)
        os.chmod(fp, 0o600)
        _env_changed(ctx)
    else:
        print(f"{C_WARN}  usage: {_ENV_USAGE}{RESET}")
    return CommandResult()


def last_reply(ctx: CommandContext) -> str:
    turns = ctx.engine.store.load_turns(ctx.cwd, chat_id=ctx.chat_id, limit=1)
    return turns[-1].response if turns else ""


def actions_for(ctx: CommandContext) -> list[Action]:
    return extract_actions(last_reply(ctx), ctx.cwd)


def open_in_editor(target: str, cwd) -> None:
    run_open(target, "", cwd)


def _act(ctx: CommandContext, act: Action) -> None:
    if act.kind == "env":
        _set_hidden(ctx, act.value)
    elif act.kind == "run":
        run_inline_shell(act.value, ctx.cwd)
    elif act.kind == "file":
        open_in_editor(act.value, ctx.cwd)
    else:
        if not webbrowser.open(act.value):
            print(f"{C_WARN}  could not open a browser · {act.value}{RESET}")


@command("/do", args=("/do",))
def _cmd_do(line: str, ctx: CommandContext) -> CommandResult | None:
    acts = actions_for(ctx)
    arg = line[3:].strip()
    if not arg:
        if not acts:
            print(f"{C_MUTED}  nothing to do in the last reply{RESET}")
            return CommandResult()
        for i, a in enumerate(acts, 1):
            print(f"  {C_ACCENT}{i}{RESET} {a.label}")
        print(f"{C_MUTED}  /do N to act · keys use a hidden prompt · commands run here with .env · files open in $EDITOR{RESET}")
        return CommandResult()
    if not arg.isdigit() or not 1 <= int(arg) <= len(acts):
        print(f"{C_MUTED}  nothing to do as {arg!r} · /do lists what the last reply asked for{RESET}")
        return CommandResult()
    _act(ctx, acts[int(arg) - 1])
    return CommandResult()
