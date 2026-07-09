"""Slash-command registry: each handler declares the lines it answers to.

``@command("/diff")`` matches the exact line ``/diff``. ``@command("/log", args=("/log",))`` matches
``/log`` and ``/log <anything>``. A line is looked up as an exact match first, then by its first word
when it has an argument. A handler that returns ``None`` (or no match at all) means "not a command":
the shell then sends the line to the agent as a prompt.

``@interactive("/c")`` registers an async handler for the same line, used by the interactive shell (inline pickers).
Every interactive line also keeps a plain handler, which answers when RAT reads lines from stdin.
"""
from __future__ import annotations

from typing import Awaitable, Callable

from rat.commands.types import CommandContext, CommandResult

Handler = Callable[[str, CommandContext], "CommandResult | None"]
AsyncHandler = Callable[[str, CommandContext], Awaitable["CommandResult | None"]]

_EXACT: dict[str, Handler] = {}
_WITH_ARGS: dict[str, Handler] = {}
_ASYNC_EXACT: dict[str, AsyncHandler] = {}
_ASYNC_WITH_ARGS: dict[str, AsyncHandler] = {}


def _register(fn, pairs) -> None:
    for table, keys in pairs:
        for key in keys:
            if key in table:
                raise ValueError(f"{key!r} already handled by {table[key].__name__}")
            table[key] = fn


def _lookup(line: str, exact: dict, with_args: dict):
    if line in exact:
        return exact[line]
    head, sep, rest = line.partition(" ")
    if sep and rest.strip():
        return with_args.get(head)
    return None


def command(*exact: str, args: tuple[str, ...] = ()) -> Callable[[Handler], Handler]:
    def register(fn: Handler) -> Handler:
        _register(fn, ((_EXACT, exact), (_WITH_ARGS, args)))
        return fn

    return register


def interactive(*exact: str, args: tuple[str, ...] = ()) -> Callable[[AsyncHandler], AsyncHandler]:
    def register(fn: AsyncHandler) -> AsyncHandler:
        _register(fn, ((_ASYNC_EXACT, exact), (_ASYNC_WITH_ARGS, args)))
        return fn

    return register


def find_handler(line: str) -> Handler | None:
    return _lookup(line, _EXACT, _WITH_ARGS)


def find_async_handler(line: str) -> AsyncHandler | None:
    return _lookup(line, _ASYNC_EXACT, _ASYNC_WITH_ARGS)


def command_failed(line: str, exc: Exception) -> CommandResult:
    """One broken command (git missing, a bad file, a bug) must not end the whole session."""
    from rat.log import warn
    from rat.style import C_ERROR, RESET

    name = line.split(" ", 1)[0]
    warn("command %s failed", name)
    print(f"{C_ERROR}  {name} failed: {type(exc).__name__}: {exc}{RESET}")
    return CommandResult()


def run_registered(line: str, ctx: CommandContext) -> CommandResult:
    handler = find_handler(line)
    if handler is None:
        return CommandResult(handled=False)
    try:
        res = handler(line, ctx)
    except Exception as exc:  # noqa: BLE001
        return command_failed(line, exc)
    return res if res is not None else CommandResult(handled=False)


def registered_names() -> set[str]:
    return set(_EXACT) | set(_WITH_ARGS)
