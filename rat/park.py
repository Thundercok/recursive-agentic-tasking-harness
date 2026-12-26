"""Graceful exit & sleep parking: drain active turns, checkpoint chats, and report on wake."""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from rat.jsonio import atomic_write_json
from rat.log import warn
from rat.secret_guard import find_secrets
from rat.session import SessionManager, session_key
from rat.style import C_ACCENT, C_MUTED, C_OK, C_WARN, RESET
from rat.ui.text import diff_stats
from rat.worktree import capture_diff

DEFAULT_DRAIN_TIMEOUT_S = 30.0
_TICK_INTERVAL_S = 1.0


def park_file(state_dir: Path) -> Path:
    return state_dir / "parked.json"


@dataclass
class ParkReport:
    parked_at: str
    drained: list[dict] = field(default_factory=list)
    interrupted: list[dict] = field(default_factory=list)
    chats: list[dict] = field(default_factory=list)
    detached_jobs: list[dict] = field(default_factory=list)
    dirty_projects: dict[str, int] = field(default_factory=dict)
    saved_path: Path | None = None


def _chat_meta_map(store, project_dir: Path) -> dict[str, dict]:
    out: dict[str, dict] = {}
    if not project_dir.is_dir():
        return out
    try:
        for meta in store.list_chats(project_dir):
            out[meta.chat_id] = {
                "title": meta.title,
                "turns": meta.turns,
                "last_agent": meta.last_agent,
                "last_model": meta.last_model,
            }
    except Exception as exc:
        from rat.log import warn
        warn("rat.park: %s", exc, once="rat.park:50")
        pass
    return out


def _dirty_file_count(project_dir: Path) -> int:
    if not project_dir.is_dir():
        return 0
    try:
        nf, _, _ = diff_stats(capture_diff(project_dir))
        return int(nf)
    except Exception as exc:
        from rat.log import warn
        warn("rat.park: %s", exc, once="rat.park:61")
        return 0


def _running_detached_jobs(state_dir: Path) -> list[dict]:
    jobs_dir = state_dir / "jobs"
    if not jobs_dir.is_dir():
        return []
    try:
        from rat import jobs

        rows = jobs.running(jobs_dir)
    except Exception as exc:
        from rat.log import warn
        warn("rat.park: %s", exc, once="rat.park:73")
        return []
    out: list[dict] = []
    for r in rows:
        cmd = str(r.get("command") or "").strip().splitlines()
        out.append(
            {
                "id": str(r.get("id") or ""),
                "project": str(r.get("project") or ""),
                "chat_id": str(r.get("chat_id") or ""),
                "command": (cmd[0][:80] if cmd else ""),
            }
        )
    return out


def park_and_checkpoint(
    ctx,
    timeout_s: float = DEFAULT_DRAIN_TIMEOUT_S,
    emit: Callable[[str], None] = print,
) -> ParkReport:
    """Drain active runs up to `timeout_s`, save global state, and write `parked.json`."""
    store = ctx.engine.store
    state = ctx.sessions.state
    state_dir = ctx.engine.cfg.state_dir

    last_tick = [0.0]
    announced = [False]

    def _on_tick(alive: int, remaining: float) -> None:
        now = time.monotonic()
        if not announced[0] or now - last_tick[0] >= _TICK_INTERVAL_S:
            announced[0] = True
            last_tick[0] = now
            emit(f"{C_MUTED}  · draining {alive} active turn(s) ({int(remaining + 0.5)}s left)…{RESET}")

    drained, interrupted = ctx.runtime.drain_all(timeout_s=timeout_s, on_tick=_on_tick)

    try:
        store.save_state(state)
    except Exception:
        warn("park: save_state failed")

    detached = _running_detached_jobs(state_dir)
    parked_at = datetime.now(timezone.utc).isoformat(timespec="seconds")

    # Gather every chat with something worth resuming: active, drained, interrupted, queued, draft, or detached job.
    entries: dict[str, dict] = {}

    def _ensure(proj: Path, chat_id: str) -> dict:
        resolved = proj.resolve()
        skey = session_key(resolved, chat_id)
        entry = entries.get(skey)
        if entry is None:
            entry = {
                "session_key": skey,
                "project": str(resolved),
                "chat_id": chat_id,
                "title": "",
                "turns": 0,
                "last_agent": "",
                "last_model": "",
                "run_state": "idle",
                "queued_count": 0,
                "running_jobs": 0,
            }
            entries[skey] = entry
        return entry

    _ensure(ctx.cwd, ctx.chat_id)

    for info in drained:
        if info.get("project") and info.get("chat_id"):
            e = _ensure(Path(info["project"]), str(info["chat_id"]))
            e["run_state"] = "drained"
            if info.get("title"):
                e["title"] = str(info["title"])

    for info in interrupted:
        if info.get("project") and info.get("chat_id"):
            e = _ensure(Path(info["project"]), str(info["chat_id"]))
            e["run_state"] = "interrupted"
            if info.get("title"):
                e["title"] = str(info["title"])

    for item in state.queued_messages or []:
        p, cid = item.get("project"), item.get("chat_id")
        if p and cid:
            _ensure(Path(p), str(cid))["queued_count"] += 1

    for proj, cid, draft in ctx.sessions.drafts_snapshot():
        e = _ensure(proj, cid)
        if find_secrets(draft):
            e["draft_redacted"] = True
        else:
            e["draft"] = draft

    for j in detached:
        if j["project"] and j["chat_id"]:
            _ensure(Path(j["project"]), j["chat_id"])["running_jobs"] += 1

    meta_cache: dict[str, dict[str, dict]] = {}
    dirty_projects: dict[str, int] = {}
    for entry in entries.values():
        p_str = entry["project"]
        if p_str not in meta_cache:
            proj_path = Path(p_str)
            meta_cache[p_str] = _chat_meta_map(store, proj_path)
            dirty_projects[p_str] = _dirty_file_count(proj_path)
        meta = meta_cache[p_str].get(entry["chat_id"])
        if meta:
            entry["title"] = entry["title"] or meta["title"]
            entry["turns"] = meta["turns"]
            entry["last_agent"] = meta["last_agent"]
            entry["last_model"] = meta["last_model"]
        entry["dirty_files"] = dirty_projects[p_str]

    chats = list(entries.values())
    payload = {
        "parked_at": parked_at,
        "active_project": str(ctx.cwd.resolve()),
        "active_chat_id": ctx.chat_id,
        "drained": drained,
        "interrupted": interrupted,
        "chats": chats,
        "detached_jobs": detached,
        "dirty_projects": {k: v for k, v in dirty_projects.items() if v > 0},
    }
    fp = park_file(state_dir)
    saved_path: Path | None = None
    try:
        atomic_write_json(fp, payload)
        saved_path = fp
    except OSError:
        warn("park: could not write %s", fp)

    return ParkReport(
        parked_at=parked_at,
        drained=drained,
        interrupted=interrupted,
        chats=chats,
        detached_jobs=detached,
        dirty_projects={k: v for k, v in dirty_projects.items() if v > 0},
        saved_path=saved_path,
    )


def format_park_report(report: ParkReport) -> list[str]:
    lines: list[str] = []
    parts = [f"{len(report.chats)} chat(s) parked"]
    if report.drained:
        parts.append(f"{len(report.drained)} drained")
    if report.interrupted:
        parts.append(f"{len(report.interrupted)} interrupted")
    queued_total = sum(int(c.get("queued_count") or 0) for c in report.chats)
    if queued_total:
        parts.append(f"{queued_total} queued")
    drafts_total = sum(1 for c in report.chats if c.get("draft"))
    if drafts_total:
        parts.append(f"{drafts_total} draft(s) saved")
    if any(c.get("draft_redacted") for c in report.chats):
        parts.append("secret draft omitted")
    if report.dirty_projects:
        files_n = sum(report.dirty_projects.values())
        parts.append(f"{files_n} dirty file(s)")
    if report.detached_jobs:
        parts.append(f"{len(report.detached_jobs)} job(s) still running")

    color = C_WARN if report.interrupted else C_OK
    lines.append(f"{color}  ✓ {' · '.join(parts)}{RESET}")

    for c in report.chats:
        if c.get("run_state") == "interrupted":
            label = c.get("title") or c.get("chat_id", "")[:8]
            lines.append(f"{C_WARN}    interrupted: {Path(c['project']).name} · {label}{RESET}")
    for j in report.detached_jobs[:3]:
        lines.append(f"{C_MUTED}    job {j['id'][:8]} keeps running: {j['command']}{RESET}")
    if len(report.detached_jobs) > 3:
        lines.append(f"{C_MUTED}    … +{len(report.detached_jobs) - 3} more running job(s){RESET}")
    return lines


def restore_parked_on_launch(
    state_dir: Path,
    sessions: SessionManager,
    emit: Callable[[str], None] = print,
) -> bool:
    """Restore saved drafts and print a one-time wake summary if `parked.json` exists."""
    fp = park_file(state_dir)
    if not fp.is_file():
        return False
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(data, dict):
        return False

    chats = [c for c in (data.get("chats") or []) if isinstance(c, dict)]
    restored_drafts = 0
    for c in chats:
        p, cid, draft = c.get("project"), c.get("chat_id"), c.get("draft")
        if p and cid and isinstance(draft, str) and draft:
            proj = Path(p)
            if not sessions.get_draft(proj, str(cid)):
                sessions.set_draft(proj, str(cid), draft)
                restored_drafts += 1

    interrupted = [c for c in chats if c.get("run_state") == "interrupted"]
    queued_total = sum(int(c.get("queued_count") or 0) for c in chats)
    prev_jobs = [j for j in (data.get("detached_jobs") or []) if isinstance(j, dict) and j.get("id")]
    still_running_ids = {j["id"] for j in _running_detached_jobs(state_dir)}
    jobs_running = sum(1 for j in prev_jobs if j["id"] in still_running_ids)
    jobs_done = len(prev_jobs) - jobs_running

    parts = [f"{len(chats)} chat(s)"]
    if interrupted:
        parts.append(f"{len(interrupted)} interrupted")
    if queued_total:
        parts.append(f"{queued_total} queued")
    if restored_drafts:
        parts.append(f"{restored_drafts} draft(s) restored")
    if jobs_running:
        parts.append(f"{jobs_running} job(s) running")
    if jobs_done:
        parts.append(f"{jobs_done} job(s) finished")

    parked_at = str(data.get("parked_at") or "").replace("T", " ").replace("+00:00", "Z")
    when = f" ({parked_at})" if parked_at else ""
    emit(f"{C_ACCENT}  ▸ woke from park{when}:{' ' if parts else ''}{' · '.join(parts)}{RESET}")
    for c in interrupted[:3]:
        label = c.get("title") or str(c.get("chat_id") or "")[:8]
        emit(f"{C_WARN}    resume interrupted: {Path(str(c.get('project') or '')).name} · {label}{RESET}")

    try:
        fp.unlink(missing_ok=True)
    except OSError:
        warn("park: could not clear %s", fp)
    return True
