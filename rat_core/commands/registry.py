"""Slash-command registry: each handler declares the lines it answers to.

``@command("/diff")`` matches the exact line ``/diff``. ``@command("/log", args=("/log",))`` matches
``/log`` and ``/log <anything>``. A line is looked up as an exact match first, then by its first word
when it has an argument. A handler that returns ``None`` (or no match at all) means "not a command":
the shell then sends the line to the agent as a prompt.
"""
from __future__ import annotations

from typing import Callable

from rat_core.commands.types import CommandContext, CommandResult

Handler = Callable[[str, CommandContext], "CommandResult | None"]

_EXACT: dict[str, Handler] = {}
_WITH_ARGS: dict[str, Handler] = {}


def command(*exact: str, args: tuple[str, ...] = ()) -> Callable[[Handler], Handler]:
    def register(fn: Handler) -> Handler:
        for table, keys in ((_EXACT, exact), (_WITH_ARGS, args)):
            for key in keys:
                if key in table:
                    raise ValueError(f"{key!r} already handled by {table[key].__name__}")
                table[key] = fn
        return fn

    return register


def find_handler(line: str) -> Handler | None:
    if line in _EXACT:
        return _EXACT[line]
    head, sep, rest = line.partition(" ")
    if sep and rest.strip():
        return _WITH_ARGS.get(head)
    return None


def run_registered(line: str, ctx: CommandContext) -> CommandResult:
    handler = find_handler(line)
    if handler is None:
        return CommandResult(handled=False)
    res = handler(line, ctx)
    return res if res is not None else CommandResult(handled=False)


def registered_names() -> set[str]:
    return set(_EXACT) | set(_WITH_ARGS)
