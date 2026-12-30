"""The Web Desk's next-action routes (server/nextActionRoutes.ts), one function per route.

The dock's "next thing" button. Which thing it is, and whether it may still be done, is decided in rat/desk_next.py
with the terminal's own rules; nothing here chooses. Each function takes the request's JSON payload and prints its
JSON answer; `python -m rat.desk <module>.<function>` runs one (rat/desk/__main__.py).
"""
from __future__ import annotations

__all__ = [
    "get_rat_next",
    "post_rat_next",
]


def get_rat_next(payload: dict) -> None:
    """GET /api/rat/next."""
    import json
    from rat.config import load_config
    from rat.desk_next import as_json, find_next
    from rat.store import WorkspaceStore
    inp = payload
    store = WorkspaceStore(load_config())
    state = store.load_state()
    found = find_next(store, state, str(inp.get("repo") or ""), only_open=True)
    print(json.dumps({"available": True, "action": as_json(store, found)}, ensure_ascii=False))


def post_rat_next(payload: dict) -> None:
    """POST /api/rat/next: commits or pushes. `key` names what the button showed; a stale one is refused."""
    import json
    from rat.config import load_config
    from rat.desk_next import do_next
    from rat.store import WorkspaceStore
    inp = payload
    store = WorkspaceStore(load_config())
    state = store.load_state()
    print(json.dumps(do_next(store, state, inp["repo"], inp["key"], confirmed=inp["confirmed"]), ensure_ascii=False))
