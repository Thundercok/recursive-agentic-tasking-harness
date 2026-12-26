"""The board: a project's chats, what each one is doing, and which of them touch the same code. Read-only.

`GET /api/rat/board` serves `board()` as it is. The TypeScript side of this shape is `src/engine/board.ts`: change both.
"""
from __future__ import annotations

import time
from pathlib import Path

from rat.coupling import WINDOW_HOURS, couplings, recent_edits
from rat.lanes import canonical
from rat.store import SessionTurn, WakeupState, WorkspaceStore
from rat.turn_spec import live_turns

MAX_SESSIONS = 40
_LEG_TURNS = 40  # how far back the changes of agent are read


def _legs(turns: list[SessionTurn]) -> list[dict]:
    """Who answered, in order, one entry per change of agent. RAT changes models by itself, so a new model is no new leg."""
    out: list[dict] = []
    for t in turns:
        agent = canonical(t.agent or "")
        if agent in ("", "handoff", "trim"):
            continue
        if out and out[-1]["agent"] == agent:
            out[-1]["model"] = t.model or out[-1]["model"]
        else:
            out.append({"agent": agent, "model": t.model or ""})
    return out


def _status(running: str, queued: int, turns: int, asks: bool, failed: bool) -> str:
    if running:
        return "working"
    if queued:
        return "queued"
    if asks:
        return "needs_you"
    if failed:
        return "failed"
    return "ready" if turns else "new"


def board(store: WorkspaceStore, project: Path, state: WakeupState | None = None, now: float | None = None) -> dict:
    project = project.resolve()
    state = state or store.load_state()
    now = now or time.time()
    chats = store.list_chats(project)[:MAX_SESSIONS]
    shown = {c.chat_id for c in chats}
    running = {s.chat_id: s for s in live_turns(store.cfg.state_dir / "turns", lambda s: Path(s.project_dir) == project)}
    builder = next((cid for cid, s in running.items() if s.config.get("mode") == "build" and not s.use_worktree), "")
    queue: dict[str, list[dict]] = {}
    for q in state.queued_messages or []:
        if q.get("project") == str(project):
            queue.setdefault(str(q.get("chat_id") or ""), []).append(q)

    edits = [e for e in recent_edits(store, project, now=now) if e.chat_id in shown]
    files: dict[str, list[str]] = {}
    check: dict[str, bool] = {}
    for e in edits:  # the newest first
        files[e.chat_id] = list(dict.fromkeys([*files.get(e.chat_id, []), *e.files]))
        if e.check is not None:
            check.setdefault(e.chat_id, e.check)

    sessions = []
    for c in chats:
        cid, mode = c.chat_id, str(running[c.chat_id].config.get("mode") or "") if c.chat_id in running else ""
        waiting = queue.get(cid, [])
        legs = _legs(store.load_turns(project, chat_id=cid, limit=_LEG_TURNS)) if c.turns else []
        sessions.append({
            "id": cid,
            "title": c.title or cid[:8],
            "status": _status(mode, len(waiting), c.turns, c.asks, c.failed),
            "mode": mode or None,
            "agent": canonical(c.last_agent) if c.last_agent else None,
            "model": c.last_model or None,
            "legs": legs,
            "turns": c.turns,
            "updated_at": c.updated_at,
            "last_line": c.last_line,
            "queued": len(waiting),
            "waiting_for": builder if waiting and builder and builder != cid and cid not in running else None,
            "files": files.get(cid, []),
            "check": {True: "passed", False: "failed", None: None}[check.get(cid)],
        })
    return {
        "available": True,
        "project": project.name,
        "window_hours": WINDOW_HOURS,
        "sessions": sessions,
        "couplings": [{"a": c.a, "b": c.b, "kind": c.kind, "a_file": c.a_file, "b_file": c.b_file}
                      for c in couplings(project, edits)],
    }
