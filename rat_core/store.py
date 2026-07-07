"""Atomic single-source-of-truth persistence for projects, chats, turns, and quotas."""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from rat_core.config import (
    DEFAULT_TOKENS_PER_PCT_5H,
    DEFAULT_TOKENS_PER_PCT_7D,
    WakeupConfig,
    load_config,
)


@dataclass
class WakeupState:
    last_project: str | None = None
    pinned_agent: str | None = None
    pinned_model: str | None = None
    effort: str = "medium"
    mode: str = "build"
    recent_models: dict[str, list[str]] | None = None
    queued_messages: list[dict[str, str | None]] | None = None
    session_configs: dict[str, dict[str, str | None]] | None = None
    unread_sessions: list[str] | None = None
    conversation_turn_counts: dict[str, int] | None = None
    lean_mode: bool = True
    assist_mode: bool = True
    diet_stats: dict[str, int] | None = None
    recent_projects: list[str] | None = None
    active_chats: dict[str, str] | None = None
    conversation_ids: dict[str, str] | None = None


@dataclass(frozen=True)
class ChatMeta:
    chat_id: str
    title: str
    updated_at: str
    turns: int
    last_agent: str = ""


@dataclass
class SessionTurn:
    timestamp: str
    agent: str
    prompt: str
    response: str
    verdict: str
    diff: str = ""
    tokens: int | None = None
    cache_read_tokens: int | None = None
    # Verifier claims it couldn't back with evidence (shown by /why).
    unsupported_claims: list[str] = field(default_factory=list)
    # Actions agy soft-denied in headless mode: [{"action", "target", "rules"}] (granted via /allow).
    denied: list[dict] = field(default_factory=list)

    @classmethod
    def make(
        cls,
        agent: str,
        prompt: str,
        response: str,
        verdict: str,
        diff: str = "",
        tokens: int | None = None,
        cache_read_tokens: int | None = None,
        unsupported_claims: list[str] | None = None,
        denied: list[dict] | None = None,
    ) -> "SessionTurn":
        return cls(
            timestamp=datetime.now(timezone.utc).isoformat(timespec="seconds"),
            agent=agent,
            prompt=prompt,
            response=response,
            verdict=verdict,
            diff=diff,
            tokens=tokens,
            cache_read_tokens=cache_read_tokens,
            unsupported_claims=list(unsupported_claims or []),
            denied=list(denied or []),
        )


_WRITE_LOCK = threading.RLock()


def _atomic_write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{threading.get_ident()}")
    with _WRITE_LOCK:
        tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)


def _antigravity_brain_roots() -> list[Path]:
    """Every Antigravity surface keeps transcripts under its own `brain/` dir; scan all that exist.

    Override with RAT_ANTIGRAVITY_BRAIN_DIRS (os.pathsep-separated) for tests or custom installs.
    """
    override = os.environ.get("RAT_ANTIGRAVITY_BRAIN_DIRS")
    if override:
        candidates = [Path(p).expanduser() for p in override.split(os.pathsep) if p]
    else:
        base = Path.home() / ".gemini"
        candidates = [base / name / "brain" for name in ("antigravity", "antigravity-cli", "antigravity-ide")]
    return [p for p in candidates if p.is_dir()]


_CLAUDE_WINDOWS = ("five_hour", "seven_day")


def claude_usage_from_event(ev: object) -> dict[str, float | int] | None:
    """Pull Claude used% (0-100) and reset times out of one `claude -p` JSON object.

    Claude Code 2.1.x emits `{"type": "rate_limit_event", "rate_limit_info": {"unifiedWindows":
    {"five_hour": {"utilization": 0.06, "resetsAt": ...}, ...}}}` on stream-json. Older builds put
    `{"rate_limits": {"five_hour": {"used_percentage": 6}}}` on the result object; both are read.
    """
    if not isinstance(ev, dict):
        return None
    snap: dict[str, float | int] = {}
    info = ev.get("rate_limit_info") if ev.get("type") == "rate_limit_event" else None
    if isinstance(info, dict):
        windows = info.get("unifiedWindows")
        if isinstance(windows, dict):
            for w in _CLAUDE_WINDOWS:
                win = windows.get(w)
                if not isinstance(win, dict):
                    continue
                util = win.get("utilization")
                if isinstance(util, (int, float)):
                    snap[f"{w}_used"] = round(float(util) * 100.0, 2)
                if isinstance(win.get("resetsAt"), (int, float)):
                    snap[f"{w}_resets_at"] = int(win["resetsAt"])
    legacy = ev.get("rate_limits")
    if isinstance(legacy, dict):
        for w in _CLAUDE_WINDOWS:
            used = (legacy.get(w) or {}).get("used_percentage")
            if isinstance(used, (int, float)):
                snap[f"{w}_used"] = float(used)
    return snap or None


def save_claude_usage_file(path: Path, snap: dict[str, float | int]) -> None:
    """Merge `snap` into the cached Claude snapshot; a window missing from `snap` keeps its old value."""
    prev: dict = {}
    if path.is_file():
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            prev = loaded if isinstance(loaded, dict) else {}
        except Exception:
            prev = {}
    merged = {**prev, **snap, "updated_at": int(time.time())}
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write_json(path, merged)


def read_claude_limits_file(path: Path) -> tuple[float | None, float | None]:
    """Return (five_hour_rem%, seven_day_rem%) from the cached Claude snapshot at `path`.

    The cache is point-in-time. With a stored `*_resets_at`, a window past its reset time reads
    as fully reset. Snapshots without reset times fall back to age: a 5h reading older than 5h
    counts as reset and a 7d reading older than 7d is dropped.
    """
    if not path.is_file():
        return None, None
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
        now = int(time.time())
        h5 = d.get("five_hour_used")
        d7 = d.get("seven_day_used")
        h5_reset = d.get("five_hour_resets_at")
        d7_reset = d.get("seven_day_resets_at")
        if isinstance(d7_reset, (int, float)) and now >= d7_reset:
            d7 = 0.0
            h5 = 0.0  # a new week starts with a fresh session window too
        if isinstance(h5_reset, (int, float)) and now >= h5_reset:
            h5 = 0.0
        age = max(0, now - int(d["updated_at"])) if d.get("updated_at") else 0
        if not isinstance(d7_reset, (int, float)):
            if age >= 7 * 86400:
                return None, None
            if age >= 5 * 3600 and h5 is not None and not isinstance(h5_reset, (int, float)):
                h5 = 0.0
        h5_r = max(0.0, 100.0 - float(h5)) if h5 is not None else None
        d7_r = max(0.0, 100.0 - float(d7)) if d7 is not None else None
        if h5_r is not None and d7_r is not None and d7_r <= 0:
            h5_r = 0.0  # exhausted week pauses the session regardless of the 5h meter
        return h5_r, d7_r
    except Exception:
        return None, None


def project_slug(project_dir: Path) -> str:
    digest = hashlib.sha1(str(project_dir.resolve()).encode("utf-8")).hexdigest()[:8]
    raw = f"{project_dir.name}_{digest}"
    return re.sub(r"[^A-Za-z0-9._-]+", "_", raw)


class WorkspaceStore:
    """Cohesive store for wakeup workspace state, multi-chat threads, and quota caches."""

    def __init__(self, cfg: WakeupConfig | None = None) -> None:
        self.cfg = cfg or load_config()
        self._lock = threading.RLock()

    # ── Global workspace state ──────────────────────────────────────────────

    def load_state(self) -> WakeupState:
        p = self.cfg.state_file
        if not p.is_file():
            return WakeupState(recent_projects=[], active_chats={}, conversation_ids={})
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                return WakeupState(recent_projects=[], active_chats={}, conversation_ids={})
            recent = data.get("recent_projects")
            ac = data.get("active_chats")
            cids = data.get("conversation_ids")
            return WakeupState(
                last_project=data.get("last_project"),
                pinned_agent=data.get("pinned_agent"),
                pinned_model=data.get("pinned_model"),
                effort=str(data.get("effort") or "medium"),
                mode=str(data.get("mode") or "build"),
                recent_models=data.get("recent_models") if isinstance(data.get("recent_models"), dict) else {},
                queued_messages=data.get("queued_messages") if isinstance(data.get("queued_messages"), list) else [],
                session_configs=data.get("session_configs") if isinstance(data.get("session_configs"), dict) else {},
                unread_sessions=[str(x) for x in data.get("unread_sessions")] if isinstance(data.get("unread_sessions"), list) else [],
                conversation_turn_counts={str(k): int(v) for k, v in data.get("conversation_turn_counts", {}).items()} if isinstance(data.get("conversation_turn_counts"), dict) else {},
                lean_mode=bool(data.get("lean_mode", True)),
                assist_mode=bool(data.get("assist_mode", True)),
                diet_stats={str(k): int(v) for k, v in data.get("diet_stats", {}).items()} if isinstance(data.get("diet_stats"), dict) else {},
                recent_projects=[str(x) for x in recent] if isinstance(recent, list) else [],
                active_chats={str(k): str(v) for k, v in ac.items()} if isinstance(ac, dict) else {},
                conversation_ids={str(k): str(v) for k, v in cids.items()} if isinstance(cids, dict) else {},
            )
        except Exception:
            return WakeupState(recent_projects=[], active_chats={}, conversation_ids={})

    def get_chat_config(self, state: WakeupState, chat_id: str) -> dict[str, str | None]:
        cfgs = state.session_configs or {}
        c = cfgs.get(chat_id)
        if isinstance(c, dict):
            return {
                "agent": c.get("agent"),
                "model": c.get("model"),
                "effort": c.get("effort") or "medium",
                "mode": c.get("mode") or "build",
            }
        return {
            "agent": state.pinned_agent,
            "model": state.pinned_model,
            "effort": state.effort or "medium",
            "mode": state.mode or "build",
        }

    def set_chat_config(self, state: WakeupState, chat_id: str, agent: str | None, model: str | None, effort: str, mode: str) -> None:
        cfgs = dict(state.session_configs or {})
        cfgs[chat_id] = {"agent": agent, "model": model, "effort": effort, "mode": mode}
        state.session_configs = cfgs

    def save_state(self, state: WakeupState) -> None:
        with self._lock:
            _atomic_write_json(
                self.cfg.state_file,
                {
                    "last_project": state.last_project,
                    "pinned_agent": state.pinned_agent,
                    "pinned_model": state.pinned_model,
                    "effort": state.effort,
                    "mode": state.mode,
                    "recent_models": state.recent_models or {},
                    "queued_messages": state.queued_messages or [],
                    "session_configs": state.session_configs or {},
                    "unread_sessions": state.unread_sessions or [],
                    "conversation_turn_counts": state.conversation_turn_counts or {},
                    "lean_mode": state.lean_mode,
                    "assist_mode": state.assist_mode,
                    "diet_stats": state.diet_stats or {},
                    "recent_projects": (state.recent_projects or [])[:12],
                    "active_chats": state.active_chats or {},
                    "conversation_ids": state.conversation_ids or {},
                },
            )

    def record_project_visit(self, project_dir: Path, state: WakeupState) -> WakeupState:
        resolved = str(project_dir.resolve())
        recent = [p for p in (state.recent_projects or []) if p != resolved]
        recent.insert(0, resolved)
        state.last_project = resolved
        state.recent_projects = recent[:12]
        self.save_state(state)
        return state

    # ── Project list (explicitly added/visited only — never dumps ~/Documents/Github) ──

    def discover_projects(self, state: WakeupState | None = None) -> list[Path]:
        st = state if state is not None else self.load_state()
        seen: set[Path] = set()
        repos: list[Path] = []
        for raw in st.recent_projects or []:
            p = Path(raw).expanduser()
            if p.is_dir():
                res = p.resolve()
                if res not in seen:
                    seen.add(res)
                    repos.append(res)
        return repos

    def add_project(self, project_dir: Path, state: WakeupState) -> Path:
        resolved = project_dir.expanduser().resolve()
        if not resolved.is_dir():
            raise FileNotFoundError(f"Directory not found: {resolved}")
        self.record_project_visit(resolved, state)
        return resolved

    def remove_project(self, query: str, state: WakeupState) -> Path | None:
        target = self.resolve_project(query, state)
        if target is None:
            return None
        t_str = str(target.resolve())
        state.recent_projects = [p for p in (state.recent_projects or []) if p != t_str]
        if state.last_project == t_str:
            state.last_project = state.recent_projects[0] if state.recent_projects else None
        self.save_state(state)
        return target

    def resolve_project(self, query: str, state: WakeupState | None = None) -> Path | None:
        q = query.strip()
        if not q:
            return None
        direct = Path(q).expanduser()
        if direct.is_dir():
            return direct.resolve()
        pool = self.discover_projects(state)
        if q.isdigit():
            idx = int(q) - 1
            return pool[idx] if 0 <= idx < len(pool) else None
        low = q.lower()
        exact = [p for p in pool if p.name.lower() == low]
        if exact:
            return exact[0]
        partial = [p for p in pool if low in p.name.lower()]
        return partial[0] if partial else None

    # ── Multi-chat per project ──────────────────────────────────────────────

    def _project_dir(self, project_dir: Path) -> Path:
        slug = project_slug(project_dir)
        d = self.cfg.sessions_dir / slug
        legacy = self.cfg.sessions_dir / f"{slug}.jsonl"
        if legacy.is_file():
            d.mkdir(parents=True, exist_ok=True)
            dest = d / "default.jsonl"
            if not dest.exists():
                legacy.rename(dest)
        return d

    def _check_file(self, project_dir: Path) -> Path:
        return self._project_dir(project_dir) / "check.txt"

    def get_check_cmd(self, project_dir: Path) -> str | None:
        """Project check command rat runs after build turns that change files (`/check`)."""
        try:
            cmd = self._check_file(project_dir).read_text(encoding="utf-8").strip()
            return cmd or None
        except OSError:
            return None

    def set_check_cmd(self, project_dir: Path, cmd: str | None) -> None:
        f = self._check_file(project_dir)
        if cmd and cmd.strip():
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text(cmd.strip() + "\n", encoding="utf-8")
        else:
            f.unlink(missing_ok=True)

    def save_last_check(self, project_dir: Path, check) -> None:
        """Keep the latest project check result (a `verifier.CheckResult`) for `/check last`."""
        f = self._project_dir(project_dir) / "last_check.json"
        f.parent.mkdir(parents=True, exist_ok=True)
        _atomic_write_json(f, {**check.__dict__, "at": int(time.time())})

    def load_last_check(self, project_dir: Path) -> dict | None:
        try:
            d = json.loads((self._project_dir(project_dir) / "last_check.json").read_text(encoding="utf-8"))
            return d if isinstance(d, dict) else None
        except (OSError, json.JSONDecodeError):
            return None

    def _titles_file(self, project_dir: Path) -> Path:
        return self._project_dir(project_dir) / "_chats.json"

    def _archived_file(self, project_dir: Path) -> Path:
        return self._project_dir(project_dir) / "_archived.json"

    def _load_archived(self, project_dir: Path) -> list[str]:
        af = self._archived_file(project_dir)
        if not af.is_file():
            return []
        try:
            d = json.loads(af.read_text(encoding="utf-8"))
            return [str(x) for x in d] if isinstance(d, list) else []
        except Exception:
            return []

    def archive_chat(self, project_dir: Path, chat_id: str, state: WakeupState) -> str:
        """Archive a chat (non-destructive) and switch active chat to another or a fresh one."""
        arch = self._load_archived(project_dir)
        if chat_id not in arch:
            arch.append(chat_id)
            _atomic_write_json(self._archived_file(project_dir), arch)
        remaining = self.list_chats(project_dir)
        next_cid = remaining[0].chat_id if remaining else self.create_chat(project_dir, state)
        self.set_active_chat(project_dir, next_cid, state)
        return next_cid

    def unarchive_chat(self, project_dir: Path, chat_id: str, state: WakeupState) -> str | None:
        """Restore a specific archived `chat_id` in `project_dir` and make it active."""
        arch = self._load_archived(project_dir)
        if chat_id not in arch:
            return None
        arch = [c for c in arch if c != chat_id]
        _atomic_write_json(self._archived_file(project_dir), arch)
        self.set_active_chat(project_dir, chat_id, state)
        return chat_id

    def list_archived_chats(self, project_dir: Path) -> list[ChatMeta]:
        """Return archived chats in `project_dir` (most recently archived first)."""
        arch = self._load_archived(project_dir)
        if not arch:
            return []
        by_id = {c.chat_id: c for c in self.list_chats(project_dir, include_archived=True)}
        return [by_id[cid] for cid in reversed(arch) if cid in by_id]

    def export_chat_context(self, project_dir: Path, chat_id: str, max_chars: int = 3200) -> str:
        """Build a compact context block from a chat's ledger + recent turns for cross-chat access."""
        from rat_core.ledger import render_state_block

        title = self.get_chat_title(project_dir, chat_id)
        turns = self.load_turns(project_dir, chat_id=chat_id, limit=0)
        st = self.get_session_state(project_dir, chat_id=chat_id)
        parts: list[str] = [f"[ARCHIVED CHAT CONTEXT: {title} ({chat_id}) · {len(turns)} turns]"]
        if not st.is_empty():
            parts.append(render_state_block(st, project_dir.name))
        if turns:
            snippets: list[str] = []
            used = sum(len(p) for p in parts)
            for t in reversed(turns[-4:]):
                resp = (t.response or "").strip()
                if len(resp) > 420:
                    resp = resp[:420] + "..."
                chunk = f"User: {t.prompt.strip()[:220]}\nAssistant ({t.agent}): {resp}"
                if used + len(chunk) > max_chars and snippets:
                    break
                snippets.append(chunk)
                used += len(chunk)
            snippets.reverse()
            parts.append("\n".join(snippets))
        parts.append("[/ARCHIVED CHAT CONTEXT]")
        return "\n\n".join(parts)

    def unarchive_last_chat(self, project_dir: Path, state: WakeupState) -> str | None:
        """Restore the most recently archived chat in `project_dir`."""
        arch = self._load_archived(project_dir)
        if not arch:
            return None
        restored = arch.pop()
        _atomic_write_json(self._archived_file(project_dir), arch)
        self.set_active_chat(project_dir, restored, state)
        return restored

    def _load_titles(self, project_dir: Path) -> dict[str, str]:
        tf = self._titles_file(project_dir)
        if not tf.is_file():
            return {}
        try:
            d = json.loads(tf.read_text(encoding="utf-8"))
            return {str(k): str(v) for k, v in d.items()} if isinstance(d, dict) else {}
        except Exception:
            return {}

    def _chat_file(self, project_dir: Path, chat_id: str) -> Path:
        safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
        return self._project_dir(project_dir) / f"{safe}.jsonl"

    def _ledger_file(self, project_dir: Path, chat_id: str) -> Path:
        safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
        return self._project_dir(project_dir) / f"{safe}.ledger.json"

    def load_ledger(self, project_dir: Path, chat_id: str = "default"):
        from rat_core.ledger import load_ledger_events

        return load_ledger_events(self._ledger_file(project_dir, chat_id))

    def append_ledger_events(self, project_dir: Path, new_events, chat_id: str = "default"):
        from rat_core.ledger import replay_ledger, save_ledger_events

        events = self.load_ledger(project_dir, chat_id)
        if new_events:
            events.extend(new_events)
            save_ledger_events(self._ledger_file(project_dir, chat_id), events)
        return replay_ledger(events)

    def get_session_state(self, project_dir: Path, chat_id: str = "default"):
        from rat_core.ledger import replay_ledger

        return replay_ledger(self.load_ledger(project_dir, chat_id))

    def list_chats(self, project_dir: Path, include_archived: bool = False) -> list[ChatMeta]:
        pdir = self._project_dir(project_dir)
        if not pdir.is_dir():
            return []
        archived = set() if include_archived else set(self._load_archived(project_dir))
        titles = self._load_titles(project_dir)
        chats: list[ChatMeta] = []
        for fp in pdir.glob("*.jsonl"):
            cid = fp.stem
            if cid in archived:
                continue
            turns = self.load_turns(project_dir, chat_id=cid, limit=0)
            title = titles.get(cid) or (turns[0].prompt.strip().splitlines()[0][:52] if turns else cid)
            updated = (
                turns[-1].timestamp
                if turns
                else datetime.fromtimestamp(fp.stat().st_mtime, tz=timezone.utc).isoformat(timespec="seconds")
            )
            chats.append(ChatMeta(cid, title, updated, len(turns), turns[-1].agent if turns else ""))
        seen = {c.chat_id for c in chats}
        for cid, title in titles.items():
            if cid not in seen and cid not in archived:
                chats.append(ChatMeta(cid, title, "", 0, ""))
        chats.sort(key=lambda c: c.updated_at, reverse=True)
        return chats

    def create_chat(self, project_dir: Path, state: WakeupState, title: str | None = None) -> str:
        cid = f"c-{uuid.uuid4().hex[:6]}"
        if title and title.strip():
            titles = self._load_titles(project_dir)
            titles[cid] = title.strip()[:60]
            _atomic_write_json(self._titles_file(project_dir), titles)
        self.set_active_chat(project_dir, cid, state)
        return cid

    def rename_chat(self, project_dir: Path, chat_id: str, new_title: str) -> None:
        titles = self._load_titles(project_dir)
        titles[chat_id] = new_title.strip()[:60]
        _atomic_write_json(self._titles_file(project_dir), titles)

    def get_active_chat(self, project_dir: Path, state: WakeupState) -> str:
        slug = project_slug(project_dir)
        if state.active_chats and slug in state.active_chats:
            return state.active_chats[slug]
        chats = self.list_chats(project_dir)
        return chats[0].chat_id if chats else "default"

    def set_active_chat(self, project_dir: Path, chat_id: str, state: WakeupState) -> None:
        if state.active_chats is None:
            state.active_chats = {}
        state.active_chats[project_slug(project_dir)] = chat_id
        self.save_state(state)

    def get_chat_title(self, project_dir: Path, chat_id: str, turns: list[SessionTurn] | None = None) -> str:
        titles = self._load_titles(project_dir)
        if chat_id in titles:
            return titles[chat_id]
        t_list = turns if turns is not None else self.load_turns(project_dir, chat_id=chat_id, limit=0)
        if t_list:
            return t_list[0].prompt.strip().splitlines()[0][:40]
        return "new chat" if chat_id.startswith("c-") else chat_id

    # ── Turns & Conversation IDs ────────────────────────────────────────────

    def load_turns(self, project_dir: Path, chat_id: str = "default", limit: int = 0) -> list[SessionTurn]:
        fp = self._chat_file(project_dir, chat_id)
        if not fp.is_file():
            return []
        turns: list[SessionTurn] = []
        for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
            if not ln.strip():
                continue
            try:
                d = json.loads(ln)
                turns.append(
                    SessionTurn(
                        timestamp=str(d.get("timestamp", "")),
                        agent=str(d.get("agent", "")),
                        prompt=str(d.get("prompt", "")),
                        response=str(d.get("response", "")),
                        verdict=str(d.get("verdict", "")),
                        diff=str(d.get("diff", "")),
                        tokens=d.get("tokens") if isinstance(d.get("tokens"), int) else None,
                        cache_read_tokens=d.get("cache_read_tokens") if isinstance(d.get("cache_read_tokens"), int) else None,
                        unsupported_claims=[str(x) for x in d.get("unsupported_claims") or []],
                        denied=[x for x in d.get("denied") or [] if isinstance(x, dict)],
                    )
                )
            except Exception:
                continue
        return turns[-limit:] if limit > 0 else turns

    def append_turn(self, project_dir: Path, turn: SessionTurn, chat_id: str = "default") -> Path:
        with self._lock:
            fp = self._chat_file(project_dir, chat_id)
            fp.parent.mkdir(parents=True, exist_ok=True)
            with fp.open("a", encoding="utf-8") as f:
                f.write(json.dumps(asdict(turn), ensure_ascii=False) + "\n")
            return fp

    def pop_turns(self, project_dir: Path, count: int = 1, chat_id: str = "default") -> list[SessionTurn]:
        if count <= 0:
            return []
        with self._lock:
            turns = self.load_turns(project_dir, chat_id=chat_id, limit=0)
            if not turns:
                return []
            n_pop = min(count, len(turns))
            kept = turns[:-n_pop]
            popped = turns[-n_pop:]
            fp = self._chat_file(project_dir, chat_id)
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_text(
                "".join(json.dumps(asdict(t), ensure_ascii=False) + "\n" for t in kept),
                encoding="utf-8",
            )
            # Trim ledger events beyond remaining turn count
            from rat_core.ledger import save_ledger_events

            evs = [e for e in self.load_ledger(project_dir, chat_id=chat_id) if e.turn <= len(kept)]
            save_ledger_events(self._ledger_file(project_dir, chat_id), evs)
            return popped

    def clear_conversation_ids_for_chat(self, project_dir: Path, state: WakeupState, chat_id: str = "default") -> None:
        pfx = f"{project_slug(project_dir)}:{chat_id}:"
        with self._lock:
            if state.conversation_ids:
                state.conversation_ids = {k: v for k, v in state.conversation_ids.items() if not k.startswith(pfx)}
            if state.conversation_turn_counts:
                state.conversation_turn_counts = {
                    k: v for k, v in state.conversation_turn_counts.items() if not k.startswith(pfx)
                }
            self.save_state(state)

    def get_conversation_id(self, project_dir: Path, agent: str, state: WakeupState, chat_id: str = "default") -> str | None:
        key = f"{project_slug(project_dir)}:{chat_id}:{agent}"
        return (state.conversation_ids or {}).get(key)

    def set_conversation_id(
        self,
        project_dir: Path,
        agent: str,
        conversation_id: str,
        state: WakeupState,
        chat_id: str = "default",
    ) -> None:
        with self._lock:
            if state.conversation_ids is None:
                state.conversation_ids = {}
            state.conversation_ids[f"{project_slug(project_dir)}:{chat_id}:{agent}"] = conversation_id
            self.save_state(state)

    def get_synced_turn_count(self, project_dir: Path, agent: str, state: WakeupState, chat_id: str = "default") -> int:
        key = f"{project_slug(project_dir)}:{chat_id}:{agent}"
        return int((state.conversation_turn_counts or {}).get(key, 0))

    def set_synced_turn_count(
        self,
        project_dir: Path,
        agent: str,
        count: int,
        state: WakeupState,
        chat_id: str = "default",
    ) -> None:
        with self._lock:
            if state.conversation_turn_counts is None:
                state.conversation_turn_counts = {}
            state.conversation_turn_counts[f"{project_slug(project_dir)}:{chat_id}:{agent}"] = count
            self.save_state(state)

    def record_diet_savings(self, state: WakeupState, category: str, tokens: int) -> None:
        if tokens <= 0:
            return
        with self._lock:
            ds = dict(state.diet_stats or {})
            ds[category] = int(ds.get(category) or 0) + int(tokens)
            state.diet_stats = ds
            self.save_state(state)

    # ── Quotas (Claude cache + Adaptive Antigravity tracker) ────────────────

    def read_claude_limits(self) -> tuple[float | None, float | None]:
        """Return (five_hour_rem%, seven_day_rem%) from cached Claude rate limits."""
        return read_claude_limits_file(self.cfg.claude_limits_file)

    def save_claude_usage(self, snap: dict[str, float | int]) -> None:
        """Merge a live Claude usage snapshot (see `claude_usage_from_event`) into the cache."""
        save_claude_usage_file(self.cfg.claude_limits_file, snap)

    def claude_limits_age(self) -> int | None:
        """Seconds since the Claude snapshot was written, or None when there is none."""
        try:
            d = json.loads(self.cfg.claude_limits_file.read_text(encoding="utf-8"))
            return max(0, int(time.time()) - int(d["updated_at"]))
        except Exception:
            return None

    def read_agy_limits(self) -> dict[str, dict[str, int | float]]:
        p = self.cfg.agy_limits_file
        if not p.is_file():
            return {}
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            return d if isinstance(d, dict) else {}
        except Exception:
            return {}

    def _scan_ide_tokens(self) -> tuple[dict[str, int], dict[str, int]]:
        """Scan Antigravity IDE transcript.jsonl files (last 7d) for per-file token totals by family."""
        cutoff = time.time() - 7 * 86400
        claude_map: dict[str, int] = {}
        gemini_map: dict[str, int] = {}
        transcripts = (
            fp
            for root in _antigravity_brain_roots()
            for fp in root.glob("*/.system_generated/logs/transcript.jsonl")
        )
        for fp in transcripts:
            try:
                if fp.stat().st_mtime < cutoff:
                    continue
                c_sum = g_sum = 0
                for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if "PLANNER_RESPONSE" not in ln:
                        continue
                    try:
                        o = json.loads(ln)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(o, dict) or o.get("type") != "PLANNER_RESPONSE":
                        continue
                    # Weighted effective tokens (cache_read weighted 0.1x to reflect actual quota burn)
                    tok = int(o.get("input_tokens") or 0) + int(o.get("output_tokens") or 0) + int((o.get("cache_read_tokens") or 0) * 0.1)
                    if tok <= 0:
                        continue
                    m = str(o.get("model") or "").lower()
                    if "claude" in m or "gpt" in m:
                        c_sum += tok
                    else:
                        g_sum += tok
                if c_sum:
                    claude_map[str(fp)] = c_sum
                if g_sum:
                    gemini_map[str(fp)] = g_sum
            except Exception:
                continue
        return claude_map, gemini_map

    def write_agy_limit(self, lane: str, seven_day_rem: int, five_hour_rem: int | None = None) -> None:
        data = self.read_agy_limits()
        prev = data.get(lane) if isinstance(data.get(lane), dict) else {}
        new_7d = max(0, min(100, int(seven_day_rem)))
        new_5h = max(0, min(100, int(five_hour_rem))) if five_hour_rem is not None else None

        tpp_7d = int(prev.get("tokens_per_pct_7d") or DEFAULT_TOKENS_PER_PCT_7D)
        tpp_5h = int(prev.get("tokens_per_pct_5h") or DEFAULT_TOKENS_PER_PCT_5H)
        spent = int(prev.get("spent_tokens") or 0)

        prev_7d = prev.get("seven_day_rem")
        if isinstance(prev_7d, (int, float)) and spent >= 50_000 and prev_7d > new_7d:
            tpp_7d = max(50_000, int(spent / (prev_7d - new_7d)))
        prev_5h = prev.get("five_hour_rem")
        if new_5h is not None and isinstance(prev_5h, (int, float)) and spent >= 50_000 and prev_5h > new_5h:
            tpp_5h = max(20_000, int(spent / (prev_5h - new_5h)))

        c_map, g_map = self._scan_ide_tokens()
        ide_baseline = c_map if lane == "agy-claude" else g_map

        entry: dict[str, object] = {
            "seven_day_rem": new_7d,
            "spent_tokens": 0,
            "tokens_per_pct_7d": tpp_7d,
            "tokens_per_pct_5h": tpp_5h,
            "ide_baseline": ide_baseline,
            "updated_at": int(time.time()),
        }
        if new_5h is not None:
            entry["five_hour_rem"] = new_5h
        elif isinstance(prev_5h, (int, float)):
            entry["five_hour_rem"] = int(prev_5h)

        data[lane] = entry  # type: ignore[assignment]
        _atomic_write_json(self.cfg.agy_limits_file, data)

    def write_claude_limit(self, seven_day_rem: float, five_hour_rem: float | None = None) -> None:
        """Persist calibrated or synced Claude remaining% as used% in `claude_limits.json`."""
        d7_rem = max(0.0, min(100.0, float(seven_day_rem)))
        d7_used: float = round(100.0 - d7_rem, 2)
        h5_used: float | None = None
        if five_hour_rem is not None:
            h5_rem = max(0.0, min(100.0, float(five_hour_rem)))
            h5_used = round(100.0 - h5_rem, 2)
        elif d7_rem <= 0.0:
            h5_used = 100.0
        else:
            h5_prev, _ = self.read_claude_limits()
            if h5_prev is not None:
                h5_used = round(100.0 - h5_prev, 2)
        _atomic_write_json(
            self.cfg.claude_limits_file,
            {
                "five_hour_used": h5_used,
                "seven_day_used": d7_used,
                "updated_at": int(time.time()),
            },
        )

    def read_credits(self) -> int | None:
        data = self.read_agy_limits()
        c = data.get("_credits")
        if isinstance(c, dict) and isinstance(c.get("remaining"), (int, float)):
            spent = int(c.get("spent_tokens") or 0)
            # Conservative rough decay: ~1 credit per 50k overflow tokens (self-calibratable)
            return max(0, int(c["remaining"]) - (spent // 50_000))
        return None

    def write_credits(self, remaining: int) -> None:
        data = self.read_agy_limits()
        data["_credits"] = {"remaining": max(0, int(remaining)), "spent_tokens": 0, "updated_at": int(time.time())}  # type: ignore[assignment]
        _atomic_write_json(self.cfg.agy_limits_file, data)

    def record_agy_usage(self, lane: str, tokens: int | None) -> None:
        if not tokens or tokens <= 0 or lane not in ("agy-claude", "agy-gemini"):
            return
        data = self.read_agy_limits()
        entry = data.get(lane)
        if not isinstance(entry, dict):
            return
        d7_before, _ = self.effective_agy_quota(lane)
        entry["spent_tokens"] = int(entry.get("spent_tokens") or 0) + int(tokens)
        data[lane] = entry
        # If lane is already at 0% included quota, overflow burns AI Credits
        if d7_before is not None and d7_before <= 0.0 and isinstance(data.get("_credits"), dict):
            data["_credits"]["spent_tokens"] = int(data["_credits"].get("spent_tokens") or 0) + int(tokens)
        _atomic_write_json(self.cfg.agy_limits_file, data)

    def effective_agy_quota(self, lane: str) -> tuple[float | None, float | None]:
        data = self.read_agy_limits()
        entry = data.get(lane)
        if not isinstance(entry, dict):
            return None, None
        base_7d = entry.get("seven_day_rem")
        base_5h = entry.get("five_hour_rem")
        spent = int(entry.get("spent_tokens") or 0)

        # Auto-sync delta tokens spent in Antigravity IDE since calibration watermark
        ide_base = entry.get("ide_baseline")
        if isinstance(ide_base, dict):
            c_map, g_map = self._scan_ide_tokens()
            cur_map = c_map if lane == "agy-claude" else g_map
            ide_delta = sum(max(0, tok - int(ide_base.get(fp, 0))) for fp, tok in cur_map.items())
            spent += ide_delta

        tpp_7d = max(1, int(entry.get("tokens_per_pct_7d") or DEFAULT_TOKENS_PER_PCT_7D))
        tpp_5h = max(1, int(entry.get("tokens_per_pct_5h") or DEFAULT_TOKENS_PER_PCT_5H))
        age_s = max(0, int(time.time()) - int(entry.get("updated_at") or 0))

        eff_7d = (
            max(0.0, min(100.0, float(base_7d) - (spent / tpp_7d)))
            if isinstance(base_7d, (int, float))
            else None
        )
        eff_5h: float | None = None
        if isinstance(base_5h, (int, float)):
            eff_5h = 100.0 if age_s >= 5 * 3600 else max(0.0, min(100.0, float(base_5h) - (spent / tpp_5h)))
        return eff_7d, eff_5h
