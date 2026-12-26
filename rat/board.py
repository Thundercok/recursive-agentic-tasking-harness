"""The board: a project's open chats, where each one is in its turn, and which of them touch the same code. Read-only.

`GET /api/rat/board` serves `board()` as it is. The field names are the web app's `BoardSession` and `SessionCoupling`
(`src/engine/workspaceBoard.ts`): that file owns the shape, this one follows it.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from rat.ask import parse_ask
from rat.coupling import WINDOW_HOURS, couplings, epoch, imports_of, recent_edits
from rat.lanes import canonical
from rat.order import offers_order
from rat.store import WakeupState, WorkspaceStore
from rat.turn_spec import TurnSpec, live_turns

MAX_SESSIONS = 40
# The board shows seven steps. A capped run that goes on, or a stronger model taking over, is still the agent at work;
# a test written because the proof asked for one belongs to the proof.
_STEPS = {n: n for n in ("do", "rules", "check", "fix", "prove", "ask", "go_on")} | {
    "continue": "do", "stronger": "do", "add_test": "prove"}


def _steps(nodes: list[str]) -> list[str]:
    out: list[str] = []
    for n in nodes:
        step = _STEPS.get(n)
        if step and (not out or out[-1] != step):
            out.append(step)
    return out


def _live_steps(spec: TurnSpec) -> list[str]:
    """The steps a running turn went through so far, the current one last."""
    nodes = ["do"]
    try:
        with open(spec.events_path, encoding="utf-8", errors="ignore") as fh:
            for line in fh:
                if '"node": "' in line:  # most lines are the agent's text
                    try:
                        nodes.append(str(json.loads(line).get("node") or ""))
                    except (ValueError, AttributeError):
                        continue  # still being written
    except OSError:
        pass
    return _steps(nodes)


def find_project(state: WakeupState, wanted: str = "", fallback: Path | None = None) -> Path | None:
    """The project `wanted` names, by folder name or path, among those RAT knows; without a name, the last one used."""
    known = [Path(p) for p in dict.fromkeys([state.last_project, *(state.recent_projects or [])]) if p]
    if fallback is not None:
        known.append(fallback.resolve())
    if wanted:
        name = wanted.strip().lower()
        known = [p for p in known if name in (p.name.lower(), str(p).lower())]
    return next((p for p in known if p.is_dir()), None)


def board(store: WorkspaceStore, project: Path, state: WakeupState | None = None, now: float | None = None) -> dict:
    project = project.resolve()
    state = state or store.load_state()
    now = now or time.time()
    chats = store.list_chats(project)[:MAX_SESSIONS]
    shown = {c.chat_id for c in chats}
    running = {s.chat_id: s for s in live_turns(store.cfg.state_dir / "turns", lambda s: Path(s.project_dir) == project)}
    builder = next((cid for cid, s in running.items() if s.config.get("mode") == "build" and not s.use_worktree), "")
    queued = dict.fromkeys(str(q.get("chat_id") or "") for q in state.queued_messages or []
                           if q.get("project") == str(project))
    rank = {cid: n for n, cid in enumerate((c for c in queued if c not in running), 1)}

    edits = [e for e in recent_edits(store, project, now=now) if e.chat_id in shown]
    touched: dict[str, list[str]] = {}
    for e in edits:  # the newest first
        touched[e.chat_id] = list(dict.fromkeys([*touched.get(e.chat_id, []), *e.files]))

    sessions = []
    for c in chats:
        cid = c.chat_id
        flow = store.last_flow(project, cid) or {}
        ask = None
        if cid in running:
            status, steps = "running", _live_steps(running[cid])
        else:
            steps = _steps([str(s.get("node") or "") for s in flow.get("path") or []])
            if c.asks:
                last = store.load_turns(project, chat_id=cid, limit=1)
                ask = parse_ask(last[-1].response)[1] if last else None
            if cid in rank:
                status = "queued"
            elif c.asks:
                status = "needs_you"
            elif c.failed or flow.get("end") == "failed":
                status = "failed"
            else:
                status = "proven" if "proven" in ((flow.get("order") or {}).get("proof"), flow.get("end")) else "done"
        files = touched.get(cid, [])
        row = {
            "id": cid,
            "title": c.title or cid[:8],
            "agent": " · ".join(x for x in (canonical(c.last_agent) if c.last_agent else "", c.last_model) if x),
            "status": status,
            "loopPath": steps,
            "touchedFiles": files,
            "importedFiles": sorted({i for f in files for i in imports_of(project, f)} - set(files)),
            "settled": c.last_line,
            "updatedAtMinutesAgo": max(0, round((now - epoch(c.updated_at)) / 60)) if c.updated_at else 0,
        }
        if status == "running":
            row["activeNode"] = steps[-1]
        elif status == "queued":
            row["queueRank"] = rank[cid]
            if builder:
                row["queuedBehindId"] = builder
        elif status == "needs_you" and ask is not None:
            row["needsYouQuestion"] = ask.question
            row["offersGoOnOrder"] = offers_order(ask)
        sessions.append(row)
    return {
        "available": True,
        "project": project.name,
        "windowHours": WINDOW_HOURS,
        "sessions": sessions,
        "couplings": [{"fromId": x.by, "toId": x.to, "kind": x.kind, "sharedFiles": list(x.files)}
                      for x in couplings(project, edits)],
    }
