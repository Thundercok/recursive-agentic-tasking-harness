"""Per-session identity, independent composer drafts, persistent queues, and unread state."""
from __future__ import annotations

import json
import threading
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from rat.jsonio import atomic_write_json, file_lock
from rat.log import warn
from rat.store import WakeupState, WorkspaceStore, project_slug


def session_key(project_dir: Path, chat_id: str) -> str:
    """Unique, collision-free key for a (project, chat_id) session."""
    return f"{project_slug(project_dir.resolve())}:{chat_id}"


@dataclass(frozen=True)
class SessionConfig:
    agent: str | None = None
    model: str | None = None
    mode: str = "auto"
    effort: str = "medium"


@dataclass(frozen=True)
class QueuedMessage:
    id: str
    project: str
    chat_id: str
    prompt: str
    agent: str | None
    model: str | None
    mode: str
    effort: str
    created_at: str
    use_worktree: bool = False  # /bg sent while the chat was busy: it still runs in its own worktree


@dataclass(frozen=True)
class SessionSummary:
    session_key: str
    project_dir: Path
    chat_id: str
    title: str
    turns: int
    updated_at: str
    config: SessionConfig
    status: Literal["working", "unread", "error", "ready"]
    queued_count: int
    live_detail: str = ""


class SessionManager:
    """Thread-safe manager for per-session config, drafts, persistent queues, and unread flags."""

    def __init__(self, store: WorkspaceStore, state: WakeupState | None = None) -> None:
        self.store = store
        self.state = state if state is not None else store.load_state()
        self._lock = threading.RLock()
        self._drafts: dict[str, str] = {}
        self._last_worktrees: dict[str, tuple[Path, str, str]] = {}

    def _pending_file(self) -> Path:
        return self.store.cfg.state_dir / "pending_worktrees.json"

    def _read_pending(self) -> dict[str, dict]:
        try:
            data = json.loads(self._pending_file().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return {str(k): v for k, v in data.items() if isinstance(v, dict)} if isinstance(data, dict) else {}

    def _write_pending(self, key: str, rec: dict | None) -> None:
        """Keep the /apply record on disk too, so a restart does not lose a /bg result (or leak its worktree)."""
        fp = self._pending_file()
        try:
            fp.parent.mkdir(parents=True, exist_ok=True)
            with file_lock(fp):
                data = self._read_pending()
                if rec is None:
                    if data.pop(key, None) is None:
                        return
                else:
                    data[key] = rec
                atomic_write_json(fp, data)
        except OSError:
            warn("session: could not save the pending worktree for %s", key)

    def set_last_worktree(self, project_dir: Path, chat_id: str, wt_path: Path, branch: str, diff: str) -> None:
        """Remember the latest worktree diff for /apply. The diff text is kept here and in the turn record, so the
        worktree it replaces is removed: nothing else points at it and it would otherwise stay on disk forever."""
        key = session_key(project_dir, chat_id)
        with self._lock:
            prev = self._last_worktrees.get(key) or self._pending_from_disk(key)
            self._last_worktrees[key] = (wt_path, branch, diff)
            self._write_pending(key, {"path": str(wt_path), "branch": branch, "diff": diff})
        if prev is not None and Path(prev[0]) != Path(wt_path):
            _remove_worktree(project_dir, prev[0], prev[1])

    def _pending_from_disk(self, key: str) -> tuple[Path, str, str] | None:
        rec = self._read_pending().get(key)
        if not rec or not isinstance(rec.get("diff"), str) or not rec["diff"].strip():
            return None
        return Path(str(rec.get("path") or "")), str(rec.get("branch") or ""), rec["diff"]

    def get_last_worktree(self, project_dir: Path, chat_id: str) -> tuple[Path, str, str] | None:
        key = session_key(project_dir, chat_id)
        with self._lock:
            got = self._last_worktrees.get(key)
            if got is None:
                got = self._pending_from_disk(key)
                if got is not None:
                    self._last_worktrees[key] = got
            return got

    def clear_last_worktree(self, project_dir: Path, chat_id: str, *, remove: bool = True) -> None:
        """Forget the pending worktree (after /apply) and, by default, delete its directory and rat-task branch."""
        key = session_key(project_dir, chat_id)
        with self._lock:
            prev = self._last_worktrees.pop(key, None) or self._pending_from_disk(key)
            self._write_pending(key, None)
        if prev is not None and remove:
            _remove_worktree(project_dir, prev[0], prev[1])

    def get_config(self, project_dir: Path, chat_id: str) -> SessionConfig:
        with self._lock:
            skey = session_key(project_dir, chat_id)
            cfgs = self.state.session_configs or {}
            c = cfgs.get(skey)
            if not isinstance(c, dict):
                c = cfgs.get(chat_id)
            if isinstance(c, dict):
                return SessionConfig(
                    agent=c.get("agent"),
                    model=c.get("model"),
                    mode=str(c.get("mode") or "build"),
                    effort=str(c.get("effort") or "medium"),
                )
            return SessionConfig(
                agent=self.state.pinned_agent,
                model=self.state.pinned_model,
                mode=str(self.state.mode or "auto"),
                effort=str(self.state.effort or "medium"),
            )

    def set_config(self, project_dir: Path, chat_id: str, config: SessionConfig, *, as_default: bool = True) -> None:
        """Set one chat's config; as_default also makes it what new chats start on (off for /sub, /brainstorm)."""
        with self._lock:
            skey = session_key(project_dir, chat_id)
            cfgs = dict(self.state.session_configs or {})
            cfgs[skey] = {
                "agent": config.agent,
                "model": config.model,
                "mode": config.mode,
                "effort": config.effort,
            }
            self.state.session_configs = cfgs
            if as_default:
                self.state.pinned_agent = config.agent
                self.state.pinned_model = config.model
                self.state.mode = config.mode
                self.state.effort = config.effort
            self.store.save_state(self.state)

    # ── Independent per-session composer drafts ─────────────────────────────

    def get_draft(self, project_dir: Path, chat_id: str) -> str:
        with self._lock:
            return self._drafts.get(session_key(project_dir, chat_id), "")

    def set_draft(self, project_dir: Path, chat_id: str, text: str) -> None:
        with self._lock:
            skey = session_key(project_dir, chat_id)
            if text:
                self._drafts[skey] = text
            else:
                self._drafts.pop(skey, None)

    # ── Persistent per-session queue ────────────────────────────────────────

    def enqueue(
        self,
        project_dir: Path,
        chat_id: str,
        prompt: str,
        config: SessionConfig | None = None,
        use_worktree: bool = False,
    ) -> QueuedMessage:
        with self._lock:
            cfg = config or self.get_config(project_dir, chat_id)
            resolved = str(project_dir.resolve())
            qmsg = QueuedMessage(
                id=uuid.uuid4().hex[:8],
                project=resolved,
                chat_id=chat_id,
                prompt=prompt,
                agent=cfg.agent,
                model=cfg.model,
                mode=cfg.mode,
                effort=cfg.effort,
                created_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                use_worktree=use_worktree,
            )
            q = list(self.state.queued_messages or [])
            q.append({
                "id": qmsg.id,
                "project": qmsg.project,
                "chat_id": qmsg.chat_id,
                "prompt": qmsg.prompt,
                "agent": qmsg.agent,
                "model": qmsg.model,
                "mode": qmsg.mode,
                "effort": qmsg.effort,
                "created_at": qmsg.created_at,
                **({"use_worktree": True} if use_worktree else {}),
            })
            self.state.queued_messages = q
            self.store.save_state(self.state)
            return qmsg

    def _to_qmsg(self, raw: dict[str, str | None]) -> QueuedMessage:
        return QueuedMessage(
            id=str(raw.get("id") or uuid.uuid4().hex[:8]),
            project=str(raw.get("project") or ""),
            chat_id=str(raw.get("chat_id") or "default"),
            prompt=str(raw.get("prompt") or ""),
            agent=raw.get("agent"),
            model=raw.get("model"),
            mode=str(raw.get("mode") or "build"),
            effort=str(raw.get("effort") or "medium"),
            created_at=str(raw.get("created_at") or ""),
            use_worktree=raw.get("use_worktree") is True,
        )

    def pop_next_queued(self, project_dir: Path, chat_id: str) -> QueuedMessage | None:
        with self._lock:
            resolved = str(project_dir.resolve())
            q = list(self.state.queued_messages or [])
            for i, item in enumerate(q):
                if item.get("project") == resolved and item.get("chat_id") == chat_id:
                    popped = q.pop(i)
                    self.state.queued_messages = q
                    self.store.save_state(self.state)
                    return self._to_qmsg(popped)
            return None

    def list_queue(self, project_dir: Path, chat_id: str) -> list[QueuedMessage]:
        with self._lock:
            resolved = str(project_dir.resolve())
            return [
                self._to_qmsg(item)
                for item in (self.state.queued_messages or [])
                if item.get("project") == resolved and item.get("chat_id") == chat_id
            ]

    def total_queued_count(self) -> int:
        with self._lock:
            return len(self.state.queued_messages or [])

    def remove_queued(self, project_dir: Path, chat_id: str, index_1based: int) -> QueuedMessage | None:
        with self._lock:
            resolved = str(project_dir.resolve())
            q = list(self.state.queued_messages or [])
            matches = [
                i for i, item in enumerate(q)
                if item.get("project") == resolved and item.get("chat_id") == chat_id
            ]
            pos = index_1based - 1
            if 0 <= pos < len(matches):
                removed = q.pop(matches[pos])
                self.state.queued_messages = q
                self.store.save_state(self.state)
                return self._to_qmsg(removed)
            return None

    def clear_queue(self, project_dir: Path, chat_id: str) -> int:
        with self._lock:
            resolved = str(project_dir.resolve())
            q = list(self.state.queued_messages or [])
            kept = [item for item in q if not (item.get("project") == resolved and item.get("chat_id") == chat_id)]
            removed = len(q) - len(kept)
            if removed:
                self.state.queued_messages = kept
                self.store.save_state(self.state)
            return removed

    # ── Unread tracking ─────────────────────────────────────────────────────

    def mark_unread(self, project_dir: Path, chat_id: str, unread: bool = True) -> None:
        with self._lock:
            skey = session_key(project_dir, chat_id)
            cur = [x for x in (self.state.unread_sessions or []) if x != skey]
            if unread:
                cur.append(skey)
            self.state.unread_sessions = cur
            self.store.save_state(self.state)

    def is_unread(self, project_dir: Path, chat_id: str) -> bool:
        with self._lock:
            return session_key(project_dir, chat_id) in (self.state.unread_sessions or [])

    def unread_count(self) -> int:
        with self._lock:
            return len(self.state.unread_sessions or [])

    # ── Cross-project session discovery ─────────────────────────────────────

    def list_all_sessions(
        self,
        current_project: Path,
        active_runs: dict[str, tuple[str, str]] | None = None,
    ) -> list[SessionSummary]:
        with self._lock:
            cur_res = current_project.resolve()
            projects: list[Path] = [cur_res]
            for p in self.store.discover_projects(self.state):
                rp = p.resolve()
                if rp not in projects:
                    projects.append(rp)

            runs = active_runs or {}
            q_counts: dict[str, int] = {}
            for item in (self.state.queued_messages or []):
                p_str = str(item.get("project") or "")
                cid = str(item.get("chat_id") or "default")
                if p_str:
                    k = session_key(Path(p_str), cid)
                    q_counts[k] = q_counts.get(k, 0) + 1

            summaries: list[SessionSummary] = []
            seen_keys: set[str] = set()
            for proj in projects:
                chats = self.store.list_chats(proj)
                active_cid = self.store.get_active_chat(proj, self.state)
                if proj == cur_res and not any(c.chat_id == active_cid for c in chats):
                    skey = session_key(proj, active_cid)
                    seen_keys.add(skey)
                    r_stat, r_det = runs.get(skey, ("", ""))
                    st: Literal["working", "unread", "error", "ready"] = (
                        "working" if r_stat == "running"
                        else ("unread" if self.is_unread(proj, active_cid)
                              else ("error" if r_stat == "error" else "ready"))
                    )
                    summaries.append(
                        SessionSummary(
                            session_key=skey,
                            project_dir=proj,
                            chat_id=active_cid,
                            title=self.store.get_chat_title(proj, active_cid, turns=[]),
                            turns=0,
                            updated_at="",
                            config=self.get_config(proj, active_cid),
                            status=st,
                            queued_count=q_counts.get(skey, 0),
                            live_detail=r_det,
                        )
                    )
                for c in chats:
                    skey = session_key(proj, c.chat_id)
                    if skey in seen_keys:
                        continue
                    seen_keys.add(skey)
                    r_stat, r_det = runs.get(skey, ("", ""))
                    st = (
                        "working" if r_stat == "running"
                        else ("unread" if self.is_unread(proj, c.chat_id)
                              else ("error" if r_stat == "error" else "ready"))
                    )
                    summaries.append(
                        SessionSummary(
                            session_key=skey,
                            project_dir=proj,
                            chat_id=c.chat_id,
                            title=c.title,
                            turns=c.turns,
                            updated_at=c.updated_at,
                            config=self.get_config(proj, c.chat_id),
                            status=st,
                            queued_count=q_counts.get(skey, 0),
                            live_detail=r_det,
                        )
                    )

            def _sort_key(s: SessionSummary) -> tuple[int, int, str]:
                prio = {"working": 0, "unread": 1, "error": 2, "ready": 3}[s.status]
                is_cur = 0 if s.project_dir == cur_res else 1
                return (prio, is_cur, "")

            summaries.sort(key=lambda s: s.updated_at, reverse=True)
            summaries.sort(key=_sort_key)
            return _nest_subchats(self.store, summaries)


def _nest_subchats(store: WorkspaceStore, summaries: list[SessionSummary]) -> list[SessionSummary]:
    """Move each subchat right under its parent (subchat order kept); orphans stay where they were."""
    from rat.subchat import load_links

    parents: dict[str, str] = {}
    for proj in {s.project_dir for s in summaries}:
        for sid, link in load_links(store, proj).items():
            if link.get("parent"):
                parents[session_key(proj, sid)] = session_key(proj, str(link["parent"]))
    keys = {s.session_key for s in summaries}
    children: dict[str, list[SessionSummary]] = {}
    for s in summaries:
        pk = parents.get(s.session_key)
        if pk and pk in keys:
            children.setdefault(pk, []).append(s)
    out: list[SessionSummary] = []
    seen: set[str] = set()

    def _emit(s: SessionSummary) -> None:
        if s.session_key in seen:
            return
        seen.add(s.session_key)
        out.append(s)
        for c in children.get(s.session_key, []):
            _emit(c)  # a /sub inside a /brainstorm chat nests two levels deep

    for s in summaries:
        pk = parents.get(s.session_key)
        if pk and pk in keys:
            continue
        _emit(s)
    for s in summaries:  # a parent loop leaves no root to start from: keep those chats listed
        _emit(s)
    return out


def _remove_worktree(project_dir: Path, wt_path: Path, branch: str) -> None:
    from rat.worktree import TaskWorktree, cleanup_worktree

    try:
        cleanup_worktree(TaskWorktree(project_dir, Path(wt_path), branch), delete_branch=bool(branch))
    except OSError:
        warn("session: could not remove worktree %s", wt_path)
