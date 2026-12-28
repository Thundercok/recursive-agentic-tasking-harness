"""Per-session identity, independent composer drafts, persistent queues, and unread state."""
from __future__ import annotations

import json
import threading
import uuid
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from rat.jsonio import atomic_write_json, file_lock
from rat.lanes import lane_name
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
    split: tuple[str, str] | None = None  # /split's (planner, editor)
    bypass_diet: bool = False
    bypass_budget: bool = False


@dataclass(frozen=True)
class SessionSummary:
    session_key: str
    project_dir: Path
    chat_id: str
    title: str
    turns: int
    updated_at: str
    config: SessionConfig
    status: Literal["asks", "error", "unread", "working", "ready"]
    queued_count: int
    live_detail: str = ""
    last_agent: str = ""
    last_model: str = ""
    last_line: str = ""
    level: int = 0  # 0 for a chat the user started, 1 for one opened under it, and so on
    link_status: str = ""  # a smaller chat's state in rat.subchat's links: waiting, running, open, asks, done …


# ^O's order: what waits on you first (a question, a failure, a reply you have not read), then what runs, then the rest
STATUS_RANK = {"asks": 0, "error": 1, "unread": 2, "working": 3, "ready": 4}


def _status(run_status: str, unread: bool, asks: bool, failed: bool = False
            ) -> Literal["asks", "error", "unread", "working", "ready"]:
    if run_status == "running":
        return "working"
    if asks:
        return "asks"
    if run_status == "error" or failed:
        return "error"
    return "unread" if unread else "ready"


class SessionManager:
    """Thread-safe manager for per-session config, drafts, persistent queues, and unread flags."""

    def __init__(self, store: WorkspaceStore, state: WakeupState | None = None) -> None:
        self.store = store
        self.state = state if state is not None else store.load_state()
        self._lock = threading.RLock()
        self.unread_meta: dict[str, tuple[str, str]] = {}  # skey -> (label, kind) for the dock's marks
        self._drafts: dict[str, str] = {}
        self._draft_owners: dict[str, tuple[str, str]] = {}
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
        """Forget the pending worktree (after /apply) and, by default, delete its directory (and its branch, if it has one)."""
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
                    agent=lane_name(c.get("agent")),
                    model=c.get("model"),
                    mode=str(c.get("mode") or "build"),
                    effort=str(c.get("effort") or "medium"),
                )
            return SessionConfig(
                agent=self.state.pinned_agent,
                model=self.state.pinned_model,
                mode=str(self.state.mode or "auto"),
                effort=str(self.state.effort or "auto"),
            )

    def set_config(self, project_dir: Path, chat_id: str, config: SessionConfig, *, as_default: bool = True) -> None:
        """Set one chat's config; as_default also makes it what new chats start on (off for /sub, /brainstorm).
        The effort becomes the default only when this call changes it: a mode switch in an old chat must not."""
        with self._lock:
            old_effort = self.get_config(project_dir, chat_id).effort
            skey = session_key(project_dir, chat_id)
            cfgs = dict(self.state.session_configs or {})
            cfgs[skey] = {
                "agent": lane_name(config.agent),
                "model": config.model,
                "mode": config.mode,
                "effort": config.effort,
            }
            self.state.session_configs = cfgs
            if as_default:
                self.state.pinned_agent = lane_name(config.agent)
                self.state.pinned_model = config.model
                self.state.mode = config.mode
                if config.effort != old_effort:
                    self.state.effort = config.effort
            self.store.save_state(self.state)

    # ── Independent per-session composer drafts ─────────────────────────────

    def is_topic_dismissed(self, project_dir: Path, chat_id: str) -> bool:
        with self._lock:
            return session_key(project_dir, chat_id) in (self.state.dismissed_topic_chats or [])

    def dismiss_topic(self, project_dir: Path, chat_id: str) -> None:
        with self._lock:
            skey = session_key(project_dir, chat_id)
            cur = list(self.state.dismissed_topic_chats or [])
            if skey not in cur:
                cur.append(skey)
                self.state.dismissed_topic_chats = cur[-500:]
                self.store.save_state(self.state)

    def clear_topic_dismissal(self, project_dir: Path, chat_id: str) -> None:
        with self._lock:
            skey = session_key(project_dir, chat_id)
            cur = list(self.state.dismissed_topic_chats or [])
            if skey in cur:
                self.state.dismissed_topic_chats = [x for x in cur if x != skey]
                self.store.save_state(self.state)

    def get_draft(self, project_dir: Path, chat_id: str) -> str:
        with self._lock:
            return self._drafts.get(session_key(project_dir, chat_id), "")

    def set_draft(self, project_dir: Path, chat_id: str, text: str) -> None:
        with self._lock:
            skey = session_key(project_dir, chat_id)
            if text:
                self._drafts[skey] = text
                self._draft_owners[skey] = (str(project_dir.resolve()), chat_id)
            else:
                self._drafts.pop(skey, None)
                self._draft_owners.pop(skey, None)

    def drafts_snapshot(self) -> list[tuple[Path, str, str]]:
        """Non-empty composer drafts as (project_dir, chat_id, text)."""
        with self._lock:
            out: list[tuple[Path, str, str]] = []
            for skey, text in self._drafts.items():
                owner = self._draft_owners.get(skey)
                if text and owner is not None:
                    out.append((Path(owner[0]), owner[1], text))
            return out

    # ── Persistent per-session queue ────────────────────────────────────────

    def enqueue(
        self,
        project_dir: Path,
        chat_id: str,
        prompt: str,
        config: SessionConfig | None = None,
        use_worktree: bool = False,
        split: tuple[str, str] | None = None,
        bypass_diet: bool = False,
        bypass_budget: bool = False,
    ) -> QueuedMessage:
        with self._lock:
            cfg = config or self.get_config(project_dir, chat_id)
            resolved = str(project_dir.resolve())
            qmsg = QueuedMessage(
                id=uuid.uuid4().hex[:8],
                project=resolved,
                chat_id=chat_id,
                prompt=prompt,
                agent=lane_name(cfg.agent),
                model=cfg.model,
                mode=cfg.mode,
                effort=cfg.effort,
                created_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                use_worktree=use_worktree,
                split=split,
                bypass_diet=bypass_diet,
                bypass_budget=bypass_budget,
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
                **({"split": list(split)} if split else {}),
                **({"bypass_diet": True} if bypass_diet else {}),
                **({"bypass_budget": True} if bypass_budget else {}),
            })
            self.state.queued_messages = q
            self.store.save_state(self.state)
            return qmsg

    def _to_qmsg(self, raw: dict) -> QueuedMessage:
        split = raw.get("split")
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
            split=(str(split[0]), str(split[1])) if isinstance(split, list) and len(split) == 2 else None,
            bypass_diet=raw.get("bypass_diet") is True,
            bypass_budget=raw.get("bypass_budget") is True,
        )

    def pop_queued(self, msg_id: str) -> QueuedMessage | None:
        with self._lock:
            q = list(self.state.queued_messages or [])
            for i, item in enumerate(q):
                if item.get("id") == msg_id:
                    popped = q.pop(i)
                    self.state.queued_messages = q
                    self.store.save_state(self.state)
                    return self._to_qmsg(popped)
            return None

    def all_queued(self) -> list[QueuedMessage]:
        """Every chat's queued messages, the oldest first."""
        with self._lock:
            return [self._to_qmsg(item) for item in (self.state.queued_messages or [])]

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

    def has_queued(self, skey: str) -> bool:
        with self._lock:
            return any(
                session_key(Path(item.get("project") or ""), item.get("chat_id") or "") == skey
                for item in (self.state.queued_messages or [])
            )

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

    def mark_unread(self, project_dir: Path, chat_id: str, unread: bool = True, *,
                    label: str | None = None, kind: str = "done") -> None:
        with self._lock:
            skey = session_key(project_dir, chat_id)
            cur = [x for x in (self.state.unread_sessions or []) if x != skey]
            if unread and not self.store.is_archived(project_dir, chat_id):
                cur.append(skey)
                self.unread_meta[skey] = (label or chat_id[:8], kind)
                resolved = str(project_dir.resolve())
                recent = list(self.state.recent_projects or [])
                if resolved not in recent:
                    try:
                        is_dir = project_dir.is_dir()
                    except OSError:
                        is_dir = False
                    if is_dir:
                        recent.insert(0, resolved)
                        self.state.recent_projects = recent
            self.state.unread_sessions = cur
            self.store.save_state(self.state)

    def is_unread(self, project_dir: Path, chat_id: str) -> bool:
        with self._lock:
            if self.store.is_archived(project_dir, chat_id):
                return False
            return session_key(project_dir, chat_id) in (self.state.unread_sessions or [])

    def unread_count(self, current_project: Path | None = None, exclude_chat: str | None = None) -> int:
        return len(self.unread_items(current_project, exclude_chat))

    def unread_items(self, current_project: Path | None = None, exclude_chat: str | None = None) -> list[tuple[str, str, str]]:
        """(label, kind, session key) per unread chat the dock should show, in the order they finished."""
        with self._lock:
            raw = list(self.state.unread_sessions or [])
            if not raw:
                return []
            visible_slugs: set[str] | None = None
            if current_project is not None:
                visible_slugs = {project_slug(current_project.resolve())}
                for p in self.store.discover_projects(self.state):
                    visible_slugs.add(project_slug(p.resolve()))
            items: list[tuple[str, str, str]] = []
            for skey in raw:
                if skey == exclude_chat or self.store.is_archived_key(skey):
                    continue
                if visible_slugs is not None:
                    slug, sep, _ = skey.rpartition(":")
                    if not sep or slug not in visible_slugs:
                        continue
                label, kind = self.unread_meta.get(skey, (skey.rpartition(":")[2][:8], "done"))
                items.append((label, kind, skey))
            return items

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
                    p_path = Path(p_str)
                    try:
                        if p_path.is_dir():
                            rp = p_path.resolve()
                            if rp not in projects:
                                projects.append(rp)
                    except OSError:
                        pass
                    k = session_key(p_path, cid)
                    q_counts[k] = q_counts.get(k, 0) + 1

            # Synthesize any running/unread chats whose project is known even if they have no turns yet
            extra_by_slug: dict[str, list[str]] = {}
            for skey in (*runs.keys(), *(self.state.unread_sessions or [])):
                slug, sep, cid = skey.rpartition(":")
                if sep and slug and cid and cid not in extra_by_slug.setdefault(slug, []):
                    extra_by_slug[slug].append(cid)

            summaries: list[SessionSummary] = []
            seen_keys: set[str] = set()
            for proj in projects:
                chats = self.store.list_chats(proj)
                active_cid = self.store.get_active_chat(proj, self.state)
                proj_slug = project_slug(proj)
                extra_cids: list[str] = []
                if proj == cur_res and not any(c.chat_id == active_cid for c in chats):
                    extra_cids.append(active_cid)
                for cid in extra_by_slug.get(proj_slug, ()):
                    if cid not in extra_cids and not any(c.chat_id == cid for c in chats):
                        if not self.store.is_archived(proj, cid):
                            extra_cids.append(cid)
                for cid in extra_cids:
                    skey = session_key(proj, cid)
                    if skey in seen_keys:
                        continue
                    seen_keys.add(skey)
                    r_stat, r_det = runs.get(skey, ("", ""))
                    st = _status(r_stat, self.is_unread(proj, cid), False)
                    summaries.append(
                        SessionSummary(
                            session_key=skey,
                            project_dir=proj,
                            chat_id=cid,
                            title=self.store.get_chat_title(proj, cid, turns=[]),
                            turns=0,
                            updated_at="",
                            config=self.get_config(proj, cid),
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
                    st = _status(r_stat, self.is_unread(proj, c.chat_id), c.asks, c.failed)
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
                            last_agent=c.last_agent,
                            last_model=c.last_model,
                            last_line=c.last_line,
                        )
                    )

            def _sort_key(s: SessionSummary) -> tuple[int, int, str]:
                prio = STATUS_RANK[s.status]
                is_cur = 0 if s.project_dir == cur_res else 1
                return (prio, is_cur, "")

            summaries.sort(key=lambda s: s.updated_at, reverse=True)
            summaries.sort(key=_sort_key)
            ordered = _nest_subchats(self.store, summaries)
            if self.state.chat_order:
                order_idx = {k: i for i, k in enumerate(self.state.chat_order)}
                pinned = sorted(
                    [s for s in ordered if s.session_key in order_idx],
                    key=lambda s: order_idx[s.session_key],
                )
                rest = [s for s in ordered if s.session_key not in order_idx]
                return pinned + rest
            return ordered


def _nest_subchats(store: WorkspaceStore, summaries: list[SessionSummary]) -> list[SessionSummary]:
    """Move each subchat right under its parent (subchat order kept); orphans stay where they were."""
    from rat.subchat import ancestors, load_links

    parents: dict[str, str] = {}
    links = {proj: load_links(store, proj) for proj in {s.project_dir for s in summaries}}
    summaries = [replace(s, level=len(ancestors(links[s.project_dir], s.chat_id)),
                         link_status=str(links[s.project_dir].get(s.chat_id, {}).get("status") or "")) for s in summaries]
    for proj, of_project in links.items():
        for sid, link in of_project.items():
            if link.get("parent"):
                parents[session_key(proj, sid)] = session_key(proj, str(link["parent"]))
    keys = {s.session_key for s in summaries}
    children: dict[str, list[SessionSummary]] = {}
    for s in summaries:
        pk = parents.get(s.session_key)
        if pk and pk in keys:
            children.setdefault(pk, []).append(s)
    prio_rank = STATUS_RANK

    def _subtree_prio(s: SessionSummary, visiting: set[str]) -> int:
        best = prio_rank[s.status]
        if s.session_key in visiting:
            return best
        visiting.add(s.session_key)
        for c in children.get(s.session_key, []):
            best = min(best, _subtree_prio(c, visiting))
        return best

    roots = [s for s in summaries if not (parents.get(s.session_key) in keys)]
    roots.sort(key=lambda s: _subtree_prio(s, set()))

    out: list[SessionSummary] = []
    seen: set[str] = set()

    def _emit(s: SessionSummary) -> None:
        if s.session_key in seen:
            return
        seen.add(s.session_key)
        out.append(s)
        for c in children.get(s.session_key, []):
            _emit(c)  # a /sub inside a /brainstorm chat nests two levels deep

    for s in roots:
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
