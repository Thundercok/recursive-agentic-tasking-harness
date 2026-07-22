"""Cross-process per-chat inbox for `/send <project> <prompt>`.

Each chat gets an optional `<chat_id>.inbox.jsonl` next to its turn log. Senders only
append under `file_lock` (cross-process flock); the owning `rat` terminal pops and runs
messages when that chat is idle, avoiding concurrent writes to the same chat or tree.
"""
from __future__ import annotations

import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from rat.jsonio import file_lock, jsonl_lines


def inbox_file(store, project_dir: Path, chat_id: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
    return store._project_dir(project_dir) / f"{safe}.inbox.jsonl"


def _read_items(fp: Path) -> list[dict]:
    if not fp.is_file():
        return []
    out: list[dict] = []
    for raw in jsonl_lines(fp.read_text(encoding="utf-8", errors="ignore")):
        raw = raw.strip()
        if not raw:
            continue
        try:
            d = json.loads(raw)
        except ValueError:
            continue
        if isinstance(d, dict) and str(d.get("prompt") or "").strip():
            out.append(d)
    return out


def _write_items(fp: Path, items: list[dict]) -> None:
    if not items:
        try:
            fp.unlink(missing_ok=True)
        except OSError:
            pass
        return
    fp.parent.mkdir(parents=True, exist_ok=True)
    tmp = fp.with_suffix(f"{fp.suffix}.tmp.{os.getpid()}")
    body = "\n".join(json.dumps(it, ensure_ascii=False) for it in items) + "\n"
    tmp.write_text(body, encoding="utf-8")
    os.replace(tmp, fp)


def enqueue(
    store,
    project_dir: Path,
    chat_id: str,
    prompt: str,
    *,
    from_project: str = "",
    from_chat: str = "",
) -> dict:
    """Append one prompt to `project_dir`/`chat_id`'s inbox under a cross-process lock."""
    text = prompt.strip()
    if not text:
        raise ValueError("empty inbox prompt")
    msg = {
        "id": f"m-{uuid.uuid4().hex[:8]}",
        "prompt": text,
        "from_project": from_project,
        "from_chat": from_chat,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    fp = inbox_file(store, project_dir, chat_id)
    with file_lock(fp):
        fp.parent.mkdir(parents=True, exist_ok=True)
        with fp.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(msg, ensure_ascii=False) + "\n")
    return msg


def list_pending(store, project_dir: Path, chat_id: str) -> list[dict]:
    fp = inbox_file(store, project_dir, chat_id)
    if not fp.is_file():
        return []
    with file_lock(fp):
        return _read_items(fp)


def pop_next(store, project_dir: Path, chat_id: str) -> dict | None:
    """Remove and return the oldest queued inbox message, or None if empty."""
    fp = inbox_file(store, project_dir, chat_id)
    if not fp.is_file():
        return None
    with file_lock(fp):
        items = _read_items(fp)
        if not items:
            _write_items(fp, [])
            return None
        head = items.pop(0)
        _write_items(fp, items)
        return head


def format_incoming(msg: dict) -> str:
    body = str(msg.get("prompt") or "").strip()
    src_p = str(msg.get("from_project") or "").strip()
    src_c = str(msg.get("from_chat") or "").strip()
    if src_p and src_c:
        return f"[from {src_p}/{src_c}]\n{body}"
    if src_p:
        return f"[from {src_p}]\n{body}"
    return body
