"""Asynchronous messages between named agents of one project.

A message waits until the recipient is free, then it is delivered as a turn, the way a finished `rat job` wakes its chat.
"""
from __future__ import annotations

import time
import uuid
from pathlib import Path

from rat.jsonio import atomic_write_json, file_lock, read_json_dict

MAIL_HEAD = "[MESSAGE FROM"
MAX_CHARS = 4000


def _file(store, project: Path) -> Path:
    return store._project_dir(project) / "_agent_mail.json"


def load(store, project: Path) -> list[dict]:
    data = read_json_dict(_file(store, project))
    rows = data.get("mail") if isinstance(data, dict) else None
    return list(rows) if isinstance(rows, list) else []


def _save(store, project: Path, rows: list[dict]) -> None:
    atomic_write_json(_file(store, project), {"mail": rows[-200:]})


def send(store, project: Path, from_id: str, to_id: str, text: str) -> dict:
    text = (text or "").strip()[:MAX_CHARS]
    if not text:
        raise ValueError("empty message")
    if from_id == to_id:
        raise ValueError("an agent does not message itself")
    row = {
        "id": uuid.uuid4().hex[:10],
        "from": from_id,
        "to": to_id,
        "text": text,
        "status": "queued",
        "at": time.time(),
    }
    with file_lock(_file(store, project)):
        rows = load(store, project)
        rows.append(row)
        _save(store, project, rows)
    return row


def pending(store, project: Path, to_id: str = "") -> list[dict]:
    rows = [r for r in load(store, project) if r.get("status") == "queued"]
    return [r for r in rows if r.get("to") == to_id] if to_id else rows


def mark(store, project: Path, mail_id: str, status: str) -> None:
    with file_lock(_file(store, project)):
        rows = load(store, project)
        for row in rows:
            if row.get("id") == mail_id:
                row["status"] = status
        _save(store, project, rows)


def delivery_prompt(from_name: str, text: str) -> str:
    return f"{MAIL_HEAD} {from_name}]\n\n{text}"


def has_pending(store, project: Path) -> bool:
    return bool(pending(store, project))
