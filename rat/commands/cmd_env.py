"""Slash commands: the project's .env (/env) and acting on the last reply (/do), without leaving RAT.

/do covers keys to set, commands to run, files to open in $EDITOR and links to open.

Secret values are read with a hidden prompt and go only to <project>/.env. They are never printed, and never
typed on the input line, since that line is saved to the prompt history file.
"""
from __future__ import annotations

import os
import re
import shlex
import sys
import subprocess
import webbrowser
from getpass import getpass

from rat import envfile
from rat.commands.helpers import run_inline_shell
from rat.commands.open_file import run_open
from rat.commands.registry import command
from rat.commands.types import CommandContext, CommandResult
from rat.quick_actions import Action, extract_actions
from rat.secret_guard import Found, find_secrets, redact, replace_secret
from rat.store import project_slug
from rat.style import C_ACCENT, C_DANGER, C_MUTED, C_OK, C_TEXT, C_WARN, RESET

_ENV_USAGE = "/env · /env set KEY · /env rm KEY · /env edit"


def _env_changed(ctx: CommandContext) -> None:
    """Keep .env out of git, and restart warm agents so the next turn sees the new keys."""
    if envfile.ensure_ignored(ctx.cwd):
        print(f"{C_MUTED}  added .env to .gitignore{RESET}")
    ctx.engine.warm_pool.close_project(project_slug(ctx.cwd))


def _set_hidden(ctx: CommandContext, key: str) -> None:
    if not envfile._KEY_RE.match(key):  # say so before the user types the secret, not after
        print(f"{C_WARN}  not a valid variable name: {key!r} (letters, digits and _, not starting with a digit){RESET}")
        return
    try:
        value = getpass(f"  {key} (hidden, Enter to cancel): ")
    except (EOFError, KeyboardInterrupt):
        value = ""
    if not value:
        print(f"{C_MUTED}  cancelled{RESET}")
        return
    _save_value(ctx, key, value)


def _save_value(ctx: CommandContext, key: str, value: str) -> bool:
    try:
        envfile.set_key(ctx.cwd, key, value)
    except ValueError as exc:
        print(f"{C_WARN}  {exc}{RESET}")
        return False
    print(f"  {C_OK}✓{RESET} {key} saved to .env {C_MUTED}(next turn uses it){RESET}")
    _env_changed(ctx)
    return True


def _ask_name(found: Found, ask) -> str | None:
    """The env name to save `found` under: Enter takes the suggestion, n drops it."""
    try:
        ans = ask(f"  save as {found.name} in .env? [Enter = yes · another NAME · n = drop]: ").strip()
    except (EOFError, KeyboardInterrupt):
        return None
    if ans.lower() in ("n", "no"):
        return None
    return found.name if ans.lower() in ("", "y", "yes") else ans


def _offer_save(ctx: CommandContext, found: Found, ask) -> str | None:
    """Ask for a name and save; the name it was saved under, or None."""
    name = _ask_name(found, ask)
    if name and _save_value(ctx, name, found.value):
        return name
    print(f"{C_MUTED}  not saved · the key is gone from this line{RESET}")
    return None


def guard_prompt(ctx: CommandContext, line: str, ask=input) -> str | None:
    """A typed prompt holding an API key never goes to the agent. Offers to save the key to .env, then
    returns the prompt with the key swapped for a note, or None when nothing else was said."""
    found = find_secrets(line)
    if not found:
        return line
    names: dict[str, str] = {}
    for f in found:
        print(f"  {C_DANGER}⛔ not sent:{RESET} {C_TEXT}that looks like {f.label}.{RESET} "
              f"{C_MUTED}(kept out of history too){RESET}")
        saved = _offer_save(ctx, f, ask)
        names[f.value] = f"{saved} in .env" if saved else "key removed"
    rest = line
    for value, note in names.items():
        rest = replace_secret(rest, value, f"[{note}]")
    if len(re.sub(r"\[[^\]]*\]", "", rest).split()) < 3:
        return None
    print(f"  {C_MUTED}sending without the key:{RESET} {rest}")
    return rest


def _list_env(ctx: CommandContext) -> None:
    keys = envfile.read(ctx.cwd)
    if not keys:
        print(f"{C_MUTED}  no .env in this project · {_ENV_USAGE}{RESET}")
        return
    print(f"{C_MUTED}  .env · values hidden{RESET}")
    for k, v in keys.items():
        print(f"  {C_ACCENT}{k}{RESET} {C_MUTED}{'set' if v else 'empty'}{RESET}")


_ENV_SET_SPACED_RE = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)\s+(\S(?:.*\S)?)$", re.S)


@command("/env", args=("/env",))
def _cmd_env(line: str, ctx: CommandContext) -> CommandResult | None:
    words = line.split(maxsplit=2)[1:]
    sub = words[0].lower() if words else ""
    arg = words[1].strip() if len(words) > 1 else ""
    found = find_secrets(arg) if sub == "set" else []
    spaced = _ENV_SET_SPACED_RE.match(arg) if sub == "set" and "=" not in arg else None
    if spaced and find_secrets(line):  # the history skipped this line too, so the value is safe to save
        _save_value(ctx, spaced.group(1), spaced.group(2))
        return CommandResult()
    if not sub:
        _list_env(ctx)
    elif found:  # the history skipped this line, so the value typed here is safe to save
        key, eq, _ = arg.partition("=")
        if eq and key.strip() and found[0].value not in key:
            _save_value(ctx, key.strip(), found[0].value)
        else:
            _offer_save(ctx, found[0], input)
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
        if not sys.stdin.isatty():
            print(f"{C_WARN}  /env edit needs a terminal for the editor{RESET}")
            return CommandResult()
        fp = envfile.env_path(ctx.cwd)
        fp.touch(mode=0o600, exist_ok=True)
        editor = os.environ.get("VISUAL") or os.environ.get("EDITOR") or "nano"
        try:
            subprocess.run([*shlex.split(editor), str(fp)], check=False)
        except FileNotFoundError:  # was "/env failed: FileNotFoundError: [Errno 2] ..."
            print(f"{C_WARN}  editor not found: {shlex.split(editor)[0]} (set $VISUAL or $EDITOR){RESET}")
            return CommandResult()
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


@command("/img", args=("/img",))
def _cmd_img(line: str, ctx: CommandContext) -> CommandResult | None:
    """Print the terminal preview of an image file, to check the preview works in this terminal."""
    from pathlib import Path

    from rat.image_info import best_preview

    rest = line.partition(" ")[2].strip()
    mono = rest == "--mono" or rest.startswith("--mono ")
    rest = rest[len("--mono"):].strip() if mono else rest
    if not rest:
        print(f"{C_MUTED}  usage: /img [--mono] <image file>{RESET}")
        return CommandResult()
    # The name as typed first: "it's.png" broke shlex, and "my photo.png" was cut at the space.
    names = [rest]
    try:
        names += shlex.split(rest)[:1]
    except ValueError:
        pass

    def _at(name: str) -> Path:
        p = Path(name).expanduser()
        return p if p.is_absolute() else ctx.cwd / p

    fp = next((_at(n) for n in names if _at(n).is_file()), None)
    if fp is None:
        print(f"{C_WARN}  ! {rest} not found{RESET}")
        return CommandResult()
    import shutil

    ts = shutil.get_terminal_size((100, 24))
    pv = best_preview(
        fp,
        "mono" if mono else "auto",
        max_cols=min(80, max(16, ts.columns - 4)),
        max_rows=min(24, max(12, ts.lines - 6)),
    )
    if pv.startswith(("\x1b_G", "\x1b]1337")):
        print("  " + pv)
        return CommandResult()
    if not pv:
        print(f"{C_WARN}  ! no preview (NO_COLOR set, Pillow missing, or not an image){RESET}")
    else:
        print("\n".join("  " + ln for ln in pv.split("\n")))
    return CommandResult()
