"""The Web Desk's routes as Python: one module per server/*.ts route file, one function per route.

The server (server/ratCoreExecutors.ts, `deskRoute(...)`) runs `python -m rat.desk <module>.<function>` with the
request's JSON payload on stdin; the function prints its JSON answer on stdout, the last line being the one the
server reads. These were Python scripts kept as string arrays inside the TypeScript, out of reach of ruff and pytest.
"""
from __future__ import annotations

import contextlib
import importlib
import io
from collections.abc import Callable

MODULES = ("agents", "archive", "chat_cli", "execution", "graph", "next_action", "status", "tree")


def resolve(route: str) -> Callable[[dict], None]:
    """The function `route` ("<module>.<function>") names; LookupError for anything not in a module's __all__."""
    mod, _, name = route.partition(".")
    if mod not in MODULES or not name.isidentifier() or name.startswith("_"):
        raise LookupError(f"no Desk route {route!r}")
    module = importlib.import_module(f"rat.desk.{mod}")
    if name not in getattr(module, "__all__", ()):
        raise LookupError(f"no Desk route {route!r}")
    return getattr(module, name)


def run(route: str, payload: dict) -> str:
    """Run one route in this process and return what it printed."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        resolve(route)(payload)
    return buf.getvalue()
