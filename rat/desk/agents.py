"""The Web Desk's named-agent routes (server/ratAgentRoutes.ts), one function per route."""
from __future__ import annotations

__all__ = [
    "get_rat_agents",
    "post_rat_agents_rename",
    "post_rat_agents_stop",
    "post_rat_agents_redirect",
]


def _project(payload: dict):
    from pathlib import Path

    from rat.board import NO_PROJECT, find_project
    from rat.config import load_config
    from rat.store import WorkspaceStore

    wanted = str(payload.get("project") or "").strip()
    if not wanted:
        return None, None, NO_PROJECT
    store = WorkspaceStore(load_config())
    found = find_project(store.load_state(), wanted, Path("."), allow_archived_slugs=True, store=store)
    if found is None or not found.is_dir():
        return store, None, f"RAT does not know a folder for {wanted!r}."
    return store, found, ""


def get_rat_agents(payload: dict) -> None:
    """GET /api/rat/agents."""
    import json

    from rat.agents import snapshot

    store, folder, err = _project(payload)
    if err:
        print(json.dumps({"available": False, "reason": err, "agents": []}))
        return
    chat_id = str(payload.get("chatId") or "").strip()
    print(json.dumps(snapshot(store, folder, chat_id), ensure_ascii=False))


def post_rat_agents_rename(payload: dict) -> None:
    """POST /api/rat/agents/rename."""
    import json

    from rat.agents import find, rename

    store, folder, err = _project(payload)
    if err:
        print(json.dumps({"ok": False, "error": err}))
        return
    who = str(payload.get("chatId") or payload.get("name") or "").strip()
    name = str(payload.get("title") or "").strip()
    found = find(store, folder, who) if who else None
    if found is None or not name:
        print(json.dumps({"ok": False, "error": "chatId and title are required."}))
        return
    print(json.dumps({"ok": True, "agent": rename(store, folder, found["id"], name)}, ensure_ascii=False))


def post_rat_agents_stop(payload: dict) -> None:
    """POST /api/rat/agents/stop."""
    import json

    from rat import desk_children
    from rat.agent_tasks import set_worker_status

    store, folder, err = _project(payload)
    chat_id = str(payload.get("chatId") or "").strip()
    if err or not chat_id:
        print(json.dumps({"ok": False, "error": err or "chatId is required."}))
        return
    n = desk_children.stop(store, folder, chat_id)
    set_worker_status(store, folder, chat_id, "cancelled")
    print(json.dumps({"ok": True, "stopped": n}))


def post_rat_agents_redirect(payload: dict) -> None:
    """POST /api/rat/agents/redirect."""
    import json

    from rat.agent_mail import send
    from rat.agents import find
    from rat import desk_children

    store, folder, err = _project(payload)
    chat_id = str(payload.get("chatId") or "").strip()
    text = str(payload.get("text") or "").strip()
    parent = str(payload.get("from") or "").strip()
    if err or not chat_id or not text:
        print(json.dumps({"ok": False, "error": err or "chatId and text are required."}))
        return
    found = find(store, folder, chat_id)
    if found is None:
        print(json.dumps({"ok": False, "error": f"no agent {chat_id!r}"}))
        return
    sender = parent or found["id"]
    if sender == found["id"]:
        print(json.dumps({"ok": False, "error": "from (the coordinator) is required to redirect a worker."}))
        return
    send(store, folder, sender, found["id"], f"Redirect: {text}")
    desk_children.hand_over(store, folder)
    print(json.dumps({"ok": True}))
