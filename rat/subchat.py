"""Subchats: small, short-lived chats a parent chat hands one job to (`/sub <task>`).

A subchat is not a copy of its parent. It starts with the parent's project notes (the state ledger) and its task,
nothing else. It keeps fewer turns verbatim and restarts sooner. When its turn ends, a short result card is added to
the parent as a turn, so the parent's agent sees it on its next call.

Links live in `_subchats.json` next to `_chats.json`: {sub_id: {"parent": id, "task": str, "status": str}}.
"""
from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from pathlib import Path

from rat.home_chat import is_home
from rat.jsonio import atomic_write_json, file_lock

SUBCHAT_AGENT = "subchat"   # agent name on the result-card turn added to the parent
SUBCHAT_HEAD = "[SUBCHAT]"
CARD_MAX_CHARS = 2000       # ~500 tokens


@dataclass(frozen=True)
class ChatProfile:
    kind: str
    rotate_tokens: int   # resumed Claude chat restarts fresh at this context size (0 = never)
    recent_window: int   # turns kept verbatim in the prompt; older ones fold into the rolling summary
    history_chars: int   # cap on those verbatim turns, in characters


def _env_int(name: str, default: int) -> int:
    try:
        return max(0, int(os.environ.get(name, str(default))))
    except ValueError:
        return default


def parent_profile() -> ChatProfile:
    return ChatProfile("parent", _env_int("RAT_ROTATE_TOKENS", 120_000), 8, 4000)


def sub_profile() -> ChatProfile:
    return ChatProfile("sub", _env_int("RAT_SUB_ROTATE_TOKENS", 30_000), 2, 1200)


def brainstorm_profile() -> ChatProfile:
    return ChatProfile("brainstorm", _env_int("RAT_BRAINSTORM_ROTATE_TOKENS", 40_000), 4, 1600)


def _links_file(store, project_dir: Path) -> Path:
    return store._project_dir(project_dir) / "_subchats.json"


def load_links(store, project_dir: Path) -> dict[str, dict]:
    import json

    fp = _links_file(store, project_dir)
    if not fp.is_file():
        return {}
    try:
        d = json.loads(fp.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return d if isinstance(d, dict) else {}


def _save_links(store, project_dir: Path, links: dict[str, dict]) -> None:
    atomic_write_json(_links_file(store, project_dir), links)


def origin_parent(store, project_dir: Path, chat_id: str) -> str | None:
    """The chat that spawned `chat_id` (both `/sub` and `/brainstorm`)."""
    link = load_links(store, project_dir).get(chat_id)
    return str(link["parent"]) if link and link.get("parent") else None


def is_brainstorm(store, project_dir: Path, chat_id: str) -> bool:
    link = load_links(store, project_dir).get(chat_id)
    return bool(link and link.get("kind") == "brainstorm")


def parent_of(store, project_dir: Path, chat_id: str) -> str | None:
    """Parent whose state ledger a `/sub` inherits (`None` for isolated `/brainstorm` chats)."""
    link = load_links(store, project_dir).get(chat_id)
    if not link or link.get("kind") == "brainstorm":
        return None
    return str(link["parent"]) if link.get("parent") else None


def profile_for(store, project_dir: Path, chat_id: str) -> ChatProfile:
    link = load_links(store, project_dir).get(chat_id)
    if link and link.get("kind") == "brainstorm":
        return brainstorm_profile()
    # A home chat lives as long as its project: it is kept short, or it becomes the one giant chat
    return sub_profile() if is_home(chat_id) or (link and (link.get("parent") or link.get("above"))) else parent_profile()


def create_subchat(store, project_dir: Path, parent_id: str, task: str) -> str:
    """Make a subchat of `parent_id` for `task`. The parent stays the active chat."""
    import uuid

    sub_id = f"s-{uuid.uuid4().hex[:6]}"
    title = next((ln.strip() for ln in task.splitlines() if ln.strip()), "subtask")
    store.rename_chat(project_dir, sub_id, f"↳ {title}"[:60])
    with file_lock(_links_file(store, project_dir)):
        links = load_links(store, project_dir)
        links[sub_id] = {"parent": parent_id, "kind": "sub", "task": task.strip(), "status": "running"}
        _save_links(store, project_dir, links)
    return sub_id


def create_brainstorm_chat(store, project_dir: Path, parent_id: str, topic: str) -> str:
    """Create a clean, isolated ideation chat linked back to `parent_id`."""
    import uuid

    bid = f"b-{uuid.uuid4().hex[:6]}"
    title = next((ln.strip() for ln in topic.splitlines() if ln.strip()), "brainstorm")
    store.rename_chat(project_dir, bid, f"✦ {title}"[:60])
    with file_lock(_links_file(store, project_dir)):
        links = load_links(store, project_dir)
        links[bid] = {"parent": parent_id, "kind": "brainstorm", "task": topic.strip() or "ideation", "status": "active"}
        _save_links(store, project_dir, links)
    return bid


def ancestors(links: dict[str, dict], chat_id: str) -> list[str]:
    """The chat above this one, the one above that, up to the chat the user types in."""
    out: list[str] = []
    while (above := str(links.get(chat_id, {}).get("parent") or "")) and above not in out:
        out.append(above)
        chat_id = above
    return out


def notes_from(store, project_dir: Path, chat_id: str) -> str | None:
    """The nearest chat above with project notes: a grandchild needs those of the chat the user types in."""
    links = load_links(store, project_dir)
    if links.get(chat_id, {}).get("kind") == "brainstorm":
        return None
    return next((c for c in ancestors(links, chat_id) if not store.get_session_state(project_dir, chat_id=c).is_empty()), None)


def set_status(store, project_dir: Path, sub_id: str, status: str) -> None:
    with file_lock(_links_file(store, project_dir)):
        links = load_links(store, project_dir)
        if sub_id in links:
            links[sub_id]["status"] = status
            _save_links(store, project_dir, links)


def sub_agent(parent_agent: str | None) -> str | None:
    """Subchats default to the cheap lane when agy is installed, else the parent's agent."""
    return "agy-cheap" if shutil.which("agy") else parent_agent


def subchat_framing(task: str) -> str:
    return (
        f"{SUBCHAT_HEAD} You are a subchat: do only the job below, then stop. "
        "End with a short result: what you found or changed, file paths, and anything left undone. "
        "Keep the result under 300 words. Do not commit and do not ask about it: the chat above does that. "
        "Ask the user only what you cannot go on without.\n\n"
        f"Job: {task.strip()}"
    )


def result_card(sub_id: str, title: str, response: str, ok: bool, head: str | None = None) -> str:
    body = (response or "").strip() or "(no output)"
    if len(body) > CARD_MAX_CHARS:
        body = body[: CARD_MAX_CHARS - 3].rstrip() + "..."
    head = head or ("done" if ok else "failed")
    return f"[SUBCHAT RESULT · {head} · {title} ({sub_id})]\n{body}\n[/SUBCHAT RESULT]"
