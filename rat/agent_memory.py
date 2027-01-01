"""Durable memory of one named agent: facts, decisions and preferences kept outside the conversation.

The chat ledger (`rat.ledger`) is per conversation and is replayed into the prompt. This store is the agent's own:
it survives thread rotation, and a later turn recalls the entries that match the request.
"""
from __future__ import annotations

import re
import time
import uuid
from pathlib import Path

from rat.jsonio import atomic_write_json, file_lock, read_json_dict

KINDS = ("fact", "decision", "preference")
MAX_ENTRIES = 40
MAX_CHARS = 240
RECALL_LIMIT = 8
_WORD = re.compile(r"\w{3,}")


def _file(store, project: Path) -> Path:
    return store._project_dir(project) / "_agent_memory.json"


def load(store, project: Path) -> dict[str, list[dict]]:
    data = read_json_dict(_file(store, project))
    return data if isinstance(data, dict) else {}


def entries_of(store, project: Path, agent_id: str) -> list[dict]:
    got = load(store, project).get(agent_id)
    return list(got) if isinstance(got, list) else []


def remember(store, project: Path, agent_id: str, kind: str, text: str) -> dict:
    """Keep one entry. The same text of the same kind is kept once."""
    kind = kind if kind in KINDS else "fact"
    text = " ".join((text or "").split())[:MAX_CHARS]
    if not text:
        raise ValueError("nothing to remember")
    with file_lock(_file(store, project)):
        data = load(store, project)
        rows = list(data.get(agent_id) or [])
        for row in rows:
            if row.get("kind") == kind and row.get("text") == text:
                return row
        row = {"id": uuid.uuid4().hex[:8], "kind": kind, "text": text, "at": time.time()}
        rows.append(row)
        data[agent_id] = rows[-MAX_ENTRIES:]
        atomic_write_json(_file(store, project), data)
        return row


def recall(store, project: Path, agent_id: str, query: str = "", limit: int = RECALL_LIMIT) -> list[dict]:
    """Entries of this agent, those that share words with `query` first. An empty query returns the newest."""
    rows = entries_of(store, project, agent_id)
    words = {w.lower() for w in _WORD.findall(query or "")}
    if not words:
        return list(reversed(rows[-limit:]))
    scored = []
    for row in rows:
        hit = len(words & {w.lower() for w in _WORD.findall(str(row.get("text") or ""))})
        if hit:
            scored.append((hit, float(row.get("at") or 0), row))
    scored.sort(key=lambda s: (s[0], s[1]), reverse=True)
    return [row for _, _, row in scored[:limit]]


def block(store, project: Path, agent_id: str, query: str = "") -> str:
    """The recalled entries as a prompt block; empty when there is nothing to say."""
    rows = recall(store, project, agent_id, query)
    if not rows:
        return ""
    lines = [f"- ({row.get('kind')}) {row.get('text')}" for row in rows]
    return "[MEMORY]\n" + "\n".join(lines)


def absorb_ledger(store, project: Path, agent_id: str) -> int:
    """Copy this chat's ledger facts, decisions and constraints into durable memory. Returns how many were new."""
    state = store.get_session_state(project, chat_id=agent_id)
    added = 0
    before = {(r.get("kind"), r.get("text")) for r in entries_of(store, project, agent_id)}
    pairs = (
        [("fact", f"{k}: {v}" if k else v) for k, v in (state.facts or {}).items()]
        + [("decision", f"{k}: {v}" if k else v) for k, v in (state.decisions or {}).items()]
        + [("preference", f"{k}: {v}" if k else v) for k, v in (state.constraints or {}).items()]
    )
    for kind, text in pairs:
        text = " ".join(str(text).split())[:MAX_CHARS]
        if not text or (kind, text) in before:
            continue
        remember(store, project, agent_id, kind, text)
        before.add((kind, text))
        added += 1
    return added
