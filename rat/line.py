"""The line: five process steps (Do -> Rules -> Check -> Prove -> You) across every repo RAT knows. Read-only.

`GET /api/rat/line` serves `line()` as it is. The field names match `src/engine/line.ts` (`LineData`, `LineProject`,
`LineCounts`, `LineJob`). Git worktrees are grouped under their main repository root, and archived chats active in
the last 24 hours stay visible so quick archiving does not leave the line empty.
"""
from __future__ import annotations

import json
import time
from collections.abc import Iterable
from pathlib import Path

from rat.ask import parse_ask
from rat.board import _live_nodes, group_projects_by_repo, known_projects, main_repo_root
from rat.coupling import WINDOW_HOURS, epoch
from rat.lanes import canonical
from rat.store import ChatMeta, WakeupState, WorkspaceStore
from rat.turn_spec import live_turns

ARCHIVED_WINDOW_SECONDS = WINDOW_HOURS * 3600
MAX_JOBS_PER_REPO = 40

# Working steps collapse into Do; add_test belongs to Prove; ask and finished turns belong to You.
_WORK_NODES = frozenset({"do", "continue", "stronger", "fix", "go_on"})
_LINE_STEP = {
    "do": "do",
    "continue": "do",
    "stronger": "do",
    "fix": "do",
    "go_on": "do",
    "rules": "rules",
    "check": "check",
    "prove": "prove",
    "add_test": "prove",
    "ask": "you",
}


def empty_counts() -> dict[str, int]:
    return {
        "turns": 0,
        "limit": 0,
        "stopped": 0,
        "toRules": 0,
        "toCheck": 0,
        "red": 0,
        "toProve": 0,
        "noProof": 0,
        "proven": 0,
    }


def count_flows(store: WorkspaceStore, project_dirs: Iterable[Path]) -> dict[str, int]:
    """Count turns and step transitions across `flows.log` for every directory belonging to one repo."""
    counts = empty_counts()
    seen_files: set[Path] = set()
    for p in project_dirs:
        fp = store.flow_file(p)
        if fp in seen_files or not fp.is_file():
            continue
        seen_files.add(fp)
        try:
            raw_lines = fp.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for raw in raw_lines:
            if not raw.strip():
                continue
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(row, dict):
                continue
            path = row.get("path")
            if not isinstance(path, list) or not path:
                continue
            nodes = [str(s.get("node") or "") for s in path if isinstance(s, dict) and s.get("node")]
            if not nodes:
                continue
            counts["turns"] += 1
            for prev, nxt in zip(nodes, nodes[1:]):
                if nxt == "continue":
                    counts["limit"] += 1
                if prev in _WORK_NODES and nxt == "rules":
                    counts["toRules"] += 1
                if prev == "rules" and nxt == "check":
                    counts["toCheck"] += 1
                if prev in ("rules", "check") and nxt == "fix":
                    counts["red"] += 1
                if prev == "check" and nxt == "prove":
                    counts["toProve"] += 1
            end = str(row.get("end") or "")
            if end == "stopped" and nodes[-1] in _WORK_NODES:
                counts["stopped"] += 1
            elif end == "passed":
                counts["noProof"] += 1
            elif end == "proven":
                counts["proven"] += 1
    return counts


def _format_wait(minutes: int) -> str:
    if minutes < 60:
        return f"waiting {minutes}m"
    hours = minutes // 60
    rem = minutes % 60
    return f"waiting {hours}h" if rem == 0 else f"waiting {hours}h {rem}m"


def _format_elapsed(minutes: int) -> str:
    if minutes < 1:
        return "<1m"
    if minutes < 60:
        return f"{minutes}m"
    return f"{minutes // 60}h"


def _step_for_live_nodes(nodes: list[str]) -> str:
    for node in reversed(nodes):
        mapped = _LINE_STEP.get(node)
        if mapped:
            return mapped
    return "do"


def _project_line(
    store: WorkspaceStore,
    state: WakeupState,
    main_root: Path,
    member_dirs: list[Path],
    all_running: list,
    now: float,
) -> dict:
    member_strs = {str(p) for p in member_dirs}
    cutoff = now - ARCHIVED_WINDOW_SECONDS

    # Merge active chats + archived chats active in the last 24h across main repo & worktrees.
    by_id: dict[str, tuple[ChatMeta, Path]] = {}
    for p in member_dirs:
        for c in store.list_chats(p, include_archived=False):
            prev = by_id.get(c.chat_id)
            if prev is None or epoch(c.updated_at) > epoch(prev[0].updated_at):
                by_id[c.chat_id] = (c, p)
        for c in store.list_archived_chats(p):
            if epoch(c.updated_at) < cutoff:
                continue
            prev = by_id.get(c.chat_id)
            if prev is None or epoch(c.updated_at) > epoch(prev[0].updated_at):
                by_id[c.chat_id] = (c, p)

    ordered = sorted(by_id.values(), key=lambda pair: epoch(pair[0].updated_at), reverse=True)[:MAX_JOBS_PER_REPO]

    running = {
        s.chat_id: s
        for s in all_running
        if main_repo_root(Path(s.project_dir)) == main_root
    }
    builder_id = next(
        (cid for cid, s in running.items() if s.config.get("mode") == "build" and not s.use_worktree),
        next(iter(running), ""),
    )
    builder_title = ""
    if builder_id:
        if builder_id in by_id:
            builder_title = by_id[builder_id][0].title or builder_id[:8]
        else:
            builder_title = (running[builder_id].prompt.strip().splitlines() or [builder_id[:8]])[0][:60]

    queued_ids = dict.fromkeys(
        str(q.get("chat_id") or "")
        for q in state.queued_messages or []
        if str(q.get("project") or "") in member_strs
        or (q.get("project") and main_repo_root(Path(str(q.get("project")))) == main_root)
    )
    queued_set = {cid for cid in queued_ids if cid and cid not in running}

    jobs: list[dict] = []
    for c, chat_dir in ordered:
        cid = c.chat_id
        flow = store.last_flow(chat_dir, cid) or {}
        title = c.title or cid[:8]
        agent = " · ".join(x for x in (canonical(c.last_agent) if c.last_agent else "", c.last_model) if x) or "rat"
        updated_min = max(0, round((now - epoch(c.updated_at)) / 60)) if c.updated_at else 0
        summary = (c.last_line or "").strip() or title

        if cid in running:
            live_nodes = _live_nodes(running[cid])
            step = _step_for_live_nodes(live_nodes)
            state_kind = "running"
            note = _format_elapsed(updated_min)
            job: dict = {
                "id": cid,
                "title": title,
                "project": main_root.name,
                "agent": agent,
                "step": step,
                "state": state_kind,
                "note": note,
                "summary": summary,
                "minutes": updated_min,
            }
        elif cid in queued_set:
            note = f"waits for {builder_title}" if builder_title else "queued"
            job = {
                "id": cid,
                "title": title,
                "project": main_root.name,
                "agent": agent,
                "step": "do",
                "state": "queued",
                "note": note,
                "summary": summary,
                "minutes": updated_min,
            }
        elif c.asks:
            last = store.load_turns(chat_dir, chat_id=cid, limit=1)
            ask = parse_ask(last[-1].response)[1] if last else None
            job = {
                "id": cid,
                "title": title,
                "project": main_root.name,
                "agent": agent,
                "step": "you",
                "state": "needs_you",
                "note": _format_wait(updated_min),
                "summary": summary,
                "minutes": updated_min,
            }
            if ask is not None and ask.question:
                job["question"] = ask.question
        else:
            end = str(flow.get("end") or "")
            if c.failed or end == "failed":
                note = "failed"
            elif "proven" in ((flow.get("order") or {}).get("proof"), end):
                note = "proven"
            elif end == "passed":
                note = "green, no proof"
            elif end == "stopped":
                note = "stopped"
            else:
                note = _format_elapsed(updated_min)
            job = {
                "id": cid,
                "title": title,
                "project": main_root.name,
                "agent": agent,
                "step": "you",
                "state": "finished",
                "note": note,
                "summary": summary,
                "minutes": updated_min,
            }
        jobs.append(job)

    return {
        "project": main_root.name,
        "counts": count_flows(store, member_dirs),
        "jobs": jobs,
    }


def line(
    store: WorkspaceStore,
    state: WakeupState | None = None,
    now: float | None = None,
    fallback: Path | None = None,
) -> dict:
    """Build the full `LineData` payload across all repos RAT knows, grouped by main repo root."""
    state = state or store.load_state()
    now = now or time.time()
    all_running = list(live_turns(store.cfg.state_dir / "turns"))
    extra_dirs = [Path(s.project_dir) for s in all_running if s.project_dir]
    extra_dirs.extend(
        Path(str(q.get("project")))
        for q in (state.queued_messages or [])
        if q.get("project")
    )
    paths = known_projects(state, fallback=fallback, extra=extra_dirs)
    groups = group_projects_by_repo(paths)
    fallback_root = main_repo_root(fallback) if fallback is not None else None

    projects: list[dict] = []
    for main_root, member_dirs in groups.items():
        if not main_root.is_dir() and not any(p.is_dir() for p in member_dirs):
            continue
        proj = _project_line(store, state, main_root, member_dirs, all_running, now)
        if proj["counts"]["turns"] > 0 or proj["jobs"] or main_root == fallback_root:
            projects.append(proj)

    return {
        "available": True,
        "projects": projects,
    }
