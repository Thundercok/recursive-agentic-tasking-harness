"""Tracked work of named agents: a task has a status and outlives the turn that opened it."""
from __future__ import annotations

import time
import uuid
from pathlib import Path

from rat.jsonio import atomic_write_json, file_lock, read_json_dict

STATUSES = ("queued", "running", "done", "failed", "cancelled")
OPEN = frozenset({"queued", "running"})


def _file(store, project: Path) -> Path:
    return store._project_dir(project) / "_agent_tasks.json"


def load(store, project: Path) -> dict[str, dict]:
    data = read_json_dict(_file(store, project))
    return data if isinstance(data, dict) else {}


def open_task(store, project: Path, agent_id: str, title: str, *, worker_id: str = "") -> dict:
    title = " ".join((title or "").split())[:80] or "task"
    row = {
        "id": f"t-{uuid.uuid4().hex[:8]}",
        "agent_id": agent_id,
        "worker_id": worker_id,
        "title": title,
        "status": "queued",
        "created": time.time(),
        "updated": time.time(),
    }
    with file_lock(_file(store, project)):
        data = load(store, project)
        data[row["id"]] = row
        atomic_write_json(_file(store, project), data)
    return row


def set_status(store, project: Path, task_id: str, status: str) -> dict | None:
    if status not in STATUSES:
        raise ValueError(f"status must be one of {', '.join(STATUSES)}")
    with file_lock(_file(store, project)):
        data = load(store, project)
        row = data.get(task_id)
        if not row:
            return None
        row["status"] = status
        row["updated"] = time.time()
        atomic_write_json(_file(store, project), data)
        return row


def for_worker(store, project: Path, worker_id: str) -> dict | None:
    return next((row for row in load(store, project).values() if row.get("worker_id") == worker_id), None)


def set_worker_status(store, project: Path, worker_id: str, status: str) -> dict | None:
    row = for_worker(store, project, worker_id)
    return set_status(store, project, row["id"], status) if row else None


def list_for(store, project: Path, agent_id: str = "") -> list[dict]:
    rows = list(load(store, project).values())
    if agent_id:
        rows = [r for r in rows if r.get("agent_id") == agent_id or r.get("worker_id") == agent_id]
    rows.sort(key=lambda r: float(r.get("updated") or 0), reverse=True)
    return rows
