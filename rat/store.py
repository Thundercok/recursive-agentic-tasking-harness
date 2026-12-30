"""Atomic single-source-of-truth persistence for projects, chats, turns, and quotas."""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
import uuid
from contextlib import contextmanager
from functools import lru_cache
from collections.abc import Callable
from dataclasses import asdict, dataclass, field, fields
from datetime import datetime, timezone
from pathlib import Path

from rat.pastes import headline, is_paste_label
from rat.config import WakeupConfig, load_config
from rat.jsonio import atomic_write_json, file_lock, jsonl_lines, merge3, read_json_dict, tail_lines
from rat.lanes import lane_name
from rat.log import warn
from rat.quota_store import QuotaCache


@dataclass
class WakeupState:
    last_project: str | None = None
    pinned_agent: str | None = None
    pinned_model: str | None = None
    effort: str = "auto"  # what new chats start on; "auto" until the user picks a level
    mode: str = "auto"
    recent_models: dict[str, list[str]] | None = None
    queued_messages: list[dict[str, str | None]] | None = None
    session_configs: dict[str, dict[str, str | None]] | None = None
    unread_sessions: list[str] | None = None
    notify: dict | None = None  # desktop banner: {"events": {name: bool}, "min_seconds": int}
    conversation_turn_counts: dict[str, int] | None = None
    lean_mode: bool = True
    assist_mode: bool = True
    compact_dock: bool = True
    diet_paused: bool = False
    diet_stats: dict[str, int] | None = None
    diet_events: list[dict] | None = None
    recent_projects: list[str] | None = None
    project_order: list[str] | None = None
    chat_order: list[str] | None = None
    active_chats: dict[str, str] | None = None
    conversation_ids: dict[str, str] | None = None
    model_efforts: dict[str, str] | None = None
    dismissed_topic_chats: list[str] | None = None
    budget_usd: float | None = None  # the Web Desk's dollar cap on all turns; None = no cap (rat.budget_guard.usd_cap_reason)
    budget_usd_since: str | None = None  # ISO time the cap was set: only runs logged from then on count against it


def _usd(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else None


@dataclass(frozen=True)
class ChatMeta:
    chat_id: str
    title: str
    updated_at: str
    turns: int
    last_agent: str = ""
    last_model: str = ""
    last_line: str = ""  # the last reply's question or first line (rat.ask.reply_preview)
    asks: bool = False  # the last reply waits on you
    failed: bool = False  # the last turn was rejected
    refused: bool = False  # the last message never got an answer (`SessionTurn.refused`); the rest is from before it
    capped: bool = False  # the last turn was cut off at its cap (`SessionTurn.capped`)
    changed_ns: int = 0  # its file's mtime: which of two chats came later when both were updated in the same second


def newest_key(meta: ChatMeta) -> tuple[float, int]:
    """Sort key for "the newest chat": `updated_at` holds whole seconds, so two chats of one second are told apart by
    their files' mtime."""
    try:
        at = datetime.fromisoformat(meta.updated_at).timestamp()
    except ValueError:  # as rat.coupling.epoch: an unreadable time sorts first
        at = 0.0
    return at, meta.changed_ns


_LIMIT_HIT = re.compile(r"\s*You['’]ve hit your [\w -]{0,40}limit\b", re.I)  # Claude Code's own words, at the start of its reply


def limit_hit(reply: str) -> bool:
    """The reply is the agent's CLI saying that its usage limit is empty."""
    return bool(_LIMIT_HIT.match(reply or ""))


def last_answered(load: Callable[[int], list[SessionTurn]]) -> list[SessionTurn]:
    """The last turn that got an answer, as a list of one; `load(n)` reads a chat's last n turns. A question the agent
    asked is still open after a reply to it was refused."""
    last = load(1)
    if not last or not last[-1].refused:
        return last
    return [t for t in load(40) if not t.refused][-1:] or last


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
    # Agent's context size on its last model call, as the CLI reported it; None when unknown (never estimated).
    context_tokens: int | None = None
    # Verifier claims it couldn't back with evidence (shown by /why).
    unsupported_claims: list[str] = field(default_factory=list)
    # Actions agy soft-denied in headless mode: [{"action", "target", "rules"}] (granted via /allow).
    denied: list[dict] = field(default_factory=list)
    # Estimated tokens per prompt part sent this turn, e.g. {"user_request": 120, "radar": 80, "total": 900}.
    # Estimates use len/4, not the provider's count. None for turns logged before this field existed.
    breakdown: dict[str, int] | None = None
    # Project check outcome for this turn: True/False when a check ran, None when it did not.
    check_passed: bool | None = None
    # Path to the turn's raw execution JSON log for `/replay`.
    raw_path: str = ""
    # Model that answered, "" for turns saved before this field existed or when the CLI chose it.
    model: str = ""
    # A retry inside one user turn: everything the turn changed so far (`diff` is this attempt's part of it).
    turn_diff: str | None = None
    # A turn cap cut the run off before its answer. The verdict is "rejected" then, but nothing was found wrong.
    capped: bool = False
    # True when this turn started a brand-new upstream agent thread (Turn 1 or after a context/session reset).
    fresh_thread: bool = False

    @property
    def failed(self) -> bool:
        return self.verdict == "rejected" and not self.capped

    @property
    def refused(self) -> bool:
        """The agent's usage limit was empty, so it never saw the message: no answer, and nobody's mistake."""
        return self.verdict == "rejected" and not self.diff and limit_hit(self.response)

    @property
    def change(self) -> str:
        """What the user's turn changed, up to and including this attempt."""
        return self.diff if self.turn_diff is None else self.turn_diff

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
        context_tokens: int | None = None,
        denied: list[dict] | None = None,
        breakdown: dict[str, int] | None = None,
        check_passed: bool | None = None,
        raw_path: str = "",
        model: str = "",
        turn_diff: str | None = None,
        capped: bool = False,
        fresh_thread: bool = False,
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
            context_tokens=context_tokens,
            unsupported_claims=list(unsupported_claims or []),
            denied=list(denied or []),
            breakdown=dict(breakdown) if breakdown else None,
            check_passed=check_passed,
            raw_path=raw_path,
            model=model or "",
            turn_diff=turn_diff,
            capped=capped,
            fresh_thread=fresh_thread,
        )



def _replace_text(fp: Path, text: str) -> None:
    """Write `fp` through a temp file in its folder, so a failed write (disk full, Ctrl-C) leaves the old file whole."""
    fp.parent.mkdir(parents=True, exist_ok=True)
    tmp = fp.with_name(f"{fp.name}.tmp.{os.getpid()}.{threading.get_ident()}")
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, fp)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _int_map(raw: object) -> dict[str, int]:
    """A {name: count} map from the state file, skipping a value that is not a number (one bad value used to make
    the whole state unreadable, so it was set aside and every pin, chat and resumable thread was forgotten)."""
    if not isinstance(raw, dict):
        return {}
    out: dict[str, int] = {}
    for k, v in raw.items():
        if isinstance(v, bool) or v is None:
            continue
        try:
            out[str(k)] = int(v)
        except (TypeError, ValueError, OverflowError):
            continue
    return out


def _with_lane_names(data: dict) -> dict:
    """State data with every saved agent under its lane name: an older RAT saved the adapter's own name
    (`claude_code`), which /agent and /model do not know. Returns a copy; `data` is left alone."""
    def fix(entry):
        return {**entry, "agent": lane_name(entry["agent"])} if isinstance(entry, dict) and isinstance(entry.get("agent"), str) else entry

    out = dict(data)
    if isinstance(out.get("pinned_agent"), str):
        out["pinned_agent"] = lane_name(out["pinned_agent"])
    if isinstance(out.get("session_configs"), dict):
        out["session_configs"] = {k: fix(v) for k, v in out["session_configs"].items()}
    if isinstance(out.get("queued_messages"), list):
        out["queued_messages"] = [fix(m) for m in out["queued_messages"]]
    return out


_SLUG_UNSAFE = re.compile(r"[^A-Za-z0-9._-]+")
_SCOPE = threading.local()  # .resolved: {path key: resolved str}, .legacy: {session folders checked}; set by read_scope()


@contextmanager
def read_scope():
    """Within this block (this thread only), a path is resolved once and a project's old `<slug>.jsonl` looked for once.

    One web request (the line, a board) resolves the same ~30 project folders ~2,000 times, each an lstat per path
    part. Outside the block nothing is kept, so a renamed folder or a re-pointed symlink is seen at once."""
    if getattr(_SCOPE, "resolved", None) is not None:
        yield
        return
    _SCOPE.resolved, _SCOPE.legacy = {}, set()
    try:
        yield
    finally:
        _SCOPE.resolved = _SCOPE.legacy = None


def resolved_str(path: Path) -> str:
    """`str(path.resolve())`, remembered inside a read_scope()."""
    memo = getattr(_SCOPE, "resolved", None)
    if memo is None:
        return str(path.resolve())
    key = str(path) if path.is_absolute() else f"{os.getcwd()}\0{path}"
    out = memo.get(key)
    if out is None:
        out = memo[key] = str(path.resolve())
    return out


def project_slug(project_dir: Path) -> str:
    digest = hashlib.sha1(resolved_str(project_dir).encode("utf-8")).hexdigest()[:8]
    return _SLUG_UNSAFE.sub("_", f"{project_dir.name}_{digest}")


MAX_RECENT_PROJECTS = 50



@lru_cache(maxsize=64)
def _last_flow_rows(path: str, mtime_ns: int, size: int) -> dict[str, dict]:
    """Each chat's last row of a flows.log, read once per version of the file: the web app's line asked it once per chat."""
    try:
        lines = Path(path).read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return {}
    out: dict[str, dict] = {}
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and isinstance(row.get("chat"), str):
            out[row["chat"]] = row
    return out

class WorkspaceStore(QuotaCache):
    """Cohesive store for wakeup workspace state, multi-chat threads, and quota caches."""

    def __init__(self, cfg: WakeupConfig | None = None) -> None:
        self.cfg = cfg or load_config()
        self._lock = threading.RLock()
        self._chat_meta_cache: dict[str, tuple[int, int, str, ChatMeta]] = {}
        self._state_base: dict = {}  # wakeup_state.json as this process last read or wrote it

    # ── Global workspace state ──────────────────────────────────────────────

    def load_state(self) -> WakeupState:
        st = self._read_state()
        self._state_base = self._state_payload(st)  # the merge base: what this process saw, in the form it saves
        return st

    def _read_state(self) -> WakeupState:
        p = self.cfg.state_file
        if not p.is_file():
            return WakeupState(recent_projects=[], active_chats={}, conversation_ids={})
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                return WakeupState(recent_projects=[], active_chats={}, conversation_ids={})
            return self._parse_state(data)
        except (OSError, ValueError, TypeError):
            try:  # keep the unreadable file so the next save cannot destroy it
                p.replace(p.with_name(f"{p.name}.corrupt-{int(time.time())}"))
            except OSError:
                pass
            return WakeupState(recent_projects=[], active_chats={}, conversation_ids={}, model_efforts={})

    @staticmethod
    def _parse_state(data: dict) -> WakeupState:
        data = _with_lane_names(data)
        recent = data.get("recent_projects")
        ac = data.get("active_chats")
        cids = data.get("conversation_ids")
        me = data.get("model_efforts")
        return WakeupState(
            last_project=data.get("last_project"),
            pinned_agent=data.get("pinned_agent"),
            pinned_model=data.get("pinned_model"),
            effort=str(data.get("effort") or "auto"),
            mode=str(data.get("mode") or "build"),
            recent_models=data.get("recent_models") if isinstance(data.get("recent_models"), dict) else {},
            queued_messages=data.get("queued_messages") if isinstance(data.get("queued_messages"), list) else [],
            session_configs=data.get("session_configs") if isinstance(data.get("session_configs"), dict) else {},
            unread_sessions=[str(x) for x in data.get("unread_sessions")] if isinstance(data.get("unread_sessions"), list) else [],
            notify=data.get("notify") if isinstance(data.get("notify"), dict) else None,
            conversation_turn_counts=_int_map(data.get("conversation_turn_counts")),
            lean_mode=bool(data.get("lean_mode", True)),
            assist_mode=bool(data.get("assist_mode", True)),
            compact_dock=bool(data.get("compact_dock", True)),
            diet_paused=bool(data.get("diet_paused", False)),
            diet_stats=_int_map(data.get("diet_stats")),
            diet_events=[x for x in data.get("diet_events") if isinstance(x, dict)][-20:] if isinstance(data.get("diet_events"), list) else [],
            recent_projects=[str(x) for x in recent] if isinstance(recent, list) else [],
            project_order=[str(x) for x in data.get("project_order")] if isinstance(data.get("project_order"), list) else [],
            chat_order=[str(x) for x in data.get("chat_order")] if isinstance(data.get("chat_order"), list) else [],
            active_chats={str(k): str(v) for k, v in ac.items()} if isinstance(ac, dict) else {},
            conversation_ids={str(k): str(v) for k, v in cids.items()} if isinstance(cids, dict) else {},
            model_efforts={str(k): str(v) for k, v in me.items()} if isinstance(me, dict) else {},
            dismissed_topic_chats=[str(x) for x in data.get("dismissed_topic_chats")] if isinstance(data.get("dismissed_topic_chats"), list) else [],
            budget_usd=_usd(data.get("budget_usd")),
            budget_usd_since=str(data["budget_usd_since"]) if data.get("budget_usd_since") else None,
        )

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
            "effort": state.effort or "auto",
            "mode": state.mode or "auto",
        }

    def set_chat_config(self, state: WakeupState, chat_id: str, agent: str | None, model: str | None, effort: str, mode: str) -> None:
        cfgs = dict(state.session_configs or {})
        cfgs[chat_id] = {"agent": agent, "model": model, "effort": effort, "mode": mode}
        state.session_configs = cfgs

    @staticmethod
    def _state_payload(state: WakeupState) -> dict:
        """What save_state writes, as a deep copy: the merge base must not change when `state` is edited in place."""
        return json.loads(json.dumps(WorkspaceStore._state_fields(state)))

    @staticmethod
    def _state_fields(state: WakeupState) -> dict:
        return {
            "last_project": state.last_project,
            "pinned_agent": state.pinned_agent,
            "pinned_model": state.pinned_model,
            "effort": state.effort,
            "mode": state.mode,
            "recent_models": state.recent_models or {},
            "queued_messages": state.queued_messages or [],
            "session_configs": state.session_configs or {},
            "unread_sessions": state.unread_sessions or [],
            "notify": state.notify or {},
            "conversation_turn_counts": state.conversation_turn_counts or {},
            "lean_mode": state.lean_mode,
            "assist_mode": state.assist_mode,
            "compact_dock": state.compact_dock,
            "diet_paused": state.diet_paused,
            "diet_stats": state.diet_stats or {},
            "diet_events": (state.diet_events or [])[-20:],
            "recent_projects": (state.recent_projects or [])[:MAX_RECENT_PROJECTS],
            "project_order": state.project_order or [],
            "chat_order": state.chat_order or [],
            "active_chats": state.active_chats or {},
            "conversation_ids": state.conversation_ids or {},
            "model_efforts": state.model_efforts or {},
            "dismissed_topic_chats": (state.dismissed_topic_chats or [])[-500:],
            "budget_usd": _usd(state.budget_usd),
            "budget_usd_since": state.budget_usd_since or None,
        }

    def save_state(self, state: WakeupState) -> None:
        """Write this process's changes since it last read or wrote the file, keeping what another process (a turn
        host, a second shell) wrote meanwhile; `state` then holds the merged result."""
        with self._lock, file_lock(self.cfg.state_file):
            ours = self._state_payload(state)
            # the file's names are fixed too, or the old one there would win the merge as someone else's change
            merged = merge3(self._state_base, ours, _with_lane_names(read_json_dict(self.cfg.state_file)))
            atomic_write_json(self.cfg.state_file, merged)
            self._adopt(state, merged)

    def _pull(self, state: WakeupState) -> None:
        """Bring what other processes wrote into `state` before a read-modify-write; unsaved changes stay changes."""
        disk = self._state_payload(self._parse_state(read_json_dict(self.cfg.state_file)))
        self._adopt(state, merge3(self._state_base, self._state_payload(state), disk), base=disk)

    def _adopt(self, state: WakeupState, data: dict, base: dict | None = None) -> None:
        fresh = self._parse_state(data)
        for f in fields(WakeupState):
            setattr(state, f.name, getattr(fresh, f.name))
        self._state_base = self._state_payload(state) if base is None else base

    def record_project_visit(self, project_dir: Path, state: WakeupState) -> WakeupState:
        resolved = str(project_dir.resolve())
        recent = [p for p in (state.recent_projects or []) if p != resolved]
        recent.insert(0, resolved)
        state.last_project = resolved
        state.recent_projects = recent[:MAX_RECENT_PROJECTS]
        self.save_state(state)
        return state

    # ── Project list (explicitly added/visited only — never dumps ~/Documents/Github) ──

    def discover_projects(self, state: WakeupState | None = None) -> list[Path]:
        st = state if state is not None else self.load_state()
        seen: set[Path] = set()
        repos: list[Path] = []
        for raw in st.recent_projects or []:
            p = Path(raw).expanduser()
            try:
                ok = p.is_dir()
            except OSError:
                ok = False
            if ok:
                res = p.resolve()
                if res not in seen:
                    seen.add(res)
                    repos.append(res)
        if st.project_order:
            order_idx: dict[str, int] = {}
            for i, raw in enumerate(st.project_order):
                try:
                    k = str(Path(raw).expanduser().resolve())
                except OSError:
                    k = str(raw)
                order_idx.setdefault(k, i)
            pinned = sorted([p for p in repos if str(p) in order_idx], key=lambda p: order_idx[str(p)])
            rest = [p for p in repos if str(p) not in order_idx]
            return pinned + rest
        return repos

    def set_project_order(self, order: list[Path | str], state: WakeupState) -> None:
        """Persist custom project order (empty list clears custom order back to recency)."""
        with self._lock:
            cleaned: list[str] = []
            seen: set[str] = set()
            for item in order:
                try:
                    resolved = str(Path(item).expanduser().resolve())
                except OSError:
                    resolved = str(item)
                if resolved and resolved not in seen:
                    seen.add(resolved)
                    cleaned.append(resolved)
            state.project_order = cleaned
            self.save_state(state)

    def set_chat_order(self, order: list[str], state: WakeupState) -> None:
        """Persist custom chat order (empty list clears custom order back to auto-sort)."""
        with self._lock:
            cleaned: list[str] = []
            seen: set[str] = set()
            for key in order:
                s = str(key).strip()
                if s and s not in seen:
                    seen.add(s)
                    cleaned.append(s)
            state.chat_order = cleaned
            self.save_state(state)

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
        if state.project_order:
            state.project_order = [p for p in state.project_order if p != t_str]
        prefix = f"{project_slug(target)}:"
        if state.unread_sessions:
            state.unread_sessions = [x for x in state.unread_sessions if not x.startswith(prefix)]
        if state.chat_order:
            state.chat_order = [x for x in state.chat_order if not x.startswith(prefix)]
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
        checked = getattr(_SCOPE, "legacy", None)
        if checked is not None and d in checked:
            return d
        legacy = self.cfg.sessions_dir / f"{slug}.jsonl"
        if legacy.is_file():
            d.mkdir(parents=True, exist_ok=True)
            dest = d / "default.jsonl"
            if not dest.exists():
                legacy.rename(dest)
        if checked is not None:
            checked.add(d)
        return d

    def last_used(self, project_dir: Path) -> float:
        """When a chat of this project was last written (epoch seconds); 0 when it has none."""
        return max((f.stat().st_mtime for f in self._project_dir(project_dir).glob("*.jsonl")), default=0.0)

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
            f.with_name("check_off").unlink(missing_ok=True)
        else:
            f.unlink(missing_ok=True)

    def check_is_off(self, project_dir: Path) -> bool:
        """The user said this project gets no check (`/check off`), so RAT does not offer one."""
        return self._check_file(project_dir).with_name("check_off").exists()

    def set_check_off(self, project_dir: Path) -> None:
        self.set_check_cmd(project_dir, None)
        f = self._check_file(project_dir).with_name("check_off")
        f.parent.mkdir(parents=True, exist_ok=True)
        f.touch()

    def save_last_check(self, project_dir: Path, check, tree: str = "", after_tree: str = "") -> bool:
        """Keep the latest project check result (a `verifier.CheckResult`) for `/check last`. True (kept as `hang`) when
        it timed out although the same command used to finish: then its time does not say the check is slow.
        `tree` is the snapshot of the files it judged, for `check_on_tree` (`after_tree` includes files the check wrote)."""
        last = self.load_last_check(project_dir) or {}
        used_to_finish = last.get("cmd") == check.cmd and (bool(last.get("hang")) or not last.get("timed_out"))
        hang = bool(check.timed_out and used_to_finish)
        f = self._project_dir(project_dir) / "last_check.json"
        f.parent.mkdir(parents=True, exist_ok=True)
        trees = self._with_tree(last, check, tree)
        if after_tree and after_tree != tree:
            trees = self._with_tree({"trees": trees}, check, after_tree)
        recent = last.get("recent") or [last.get("seconds") or 0] if last.get("cmd") == check.cmd else []
        atomic_write_json(f, {**check.__dict__, "at": int(time.time()), "hang": hang, "trees": trees,
                              "recent": [*recent, check.seconds][-5:]})
        return hang

    @staticmethod
    def _with_tree(last: dict, check, tree: str, in_copy: bool = False) -> dict:
        """The kept results per snapshot, the newest ten, with this one."""
        trees = dict(last.get("trees") or {})
        if tree and not check.timed_out:
            trees.pop(tree, None)
            trees[tree] = {"cmd": check.cmd, "exit_code": check.exit_code, "tail": check.tail,
                           "failing": sorted(check.failing_tests), "in_copy": in_copy}
        return dict(list(trees.items())[-10:])

    def save_start_check(self, project_dir: Path, check, tree: str) -> None:
        """Keep what the check says about a turn's start, found on a clean copy. `/check last` stays what it was."""
        last = self.load_last_check(project_dir) or {}
        f = self._project_dir(project_dir) / "last_check.json"
        atomic_write_json(f, {**last, "trees": self._with_tree(last, check, tree, in_copy=True)})

    def check_on_tree(self, project_dir: Path, cmd: str, tree: str) -> dict | None:
        """The kept result of `cmd` on exactly the files of the snapshot `tree`, or None.
        One kept by an older RAT, without its failing tests, is not used."""
        kept = ((self.load_last_check(project_dir) or {}).get("trees") or {}).get(tree)
        return kept if kept and kept.get("cmd") == cmd and "failing" in kept else None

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

    def _load_archived_slug(self, slug: str) -> list[str]:
        af = self.cfg.sessions_dir / slug / "_archived.json"
        if not af.is_file():
            return []
        try:
            d = json.loads(af.read_text(encoding="utf-8"))
            return [str(x) for x in d] if isinstance(d, list) else []
        except Exception:
            warn("store: unreadable %s", af)
            return []

    def _load_archived(self, project_dir: Path) -> list[str]:
        return self._load_archived_slug(project_slug(project_dir))

    def is_archived(self, project_dir: Path, chat_id: str) -> bool:
        return chat_id in self._load_archived(project_dir)

    def is_archived_key(self, session_key: str) -> bool:
        slug, sep, cid = session_key.rpartition(":")
        if not sep or not slug or not cid:
            return False
        return cid in self._load_archived_slug(slug)

    def archive_chat(self, project_dir: Path, chat_id: str, state: WakeupState) -> str:
        """Archive a chat (non-destructive). Archiving the active chat switches to another or a fresh one; archiving
        any other chat keeps the active one, which is returned."""
        slug = project_slug(project_dir)
        active = (state.active_chats or {}).get(slug)
        with file_lock(self._archived_file(project_dir)):
            arch = self._load_archived(project_dir)
            if chat_id not in arch:
                arch.append(chat_id)
                atomic_write_json(self._archived_file(project_dir), arch)
        skey = f"{slug}:{chat_id}"
        state_dirty = False
        if state.unread_sessions and skey in state.unread_sessions:
            state.unread_sessions = [x for x in state.unread_sessions if x != skey]
            state_dirty = True
        if state.chat_order and skey in state.chat_order:
            state.chat_order = [x for x in state.chat_order if x != skey]
            state_dirty = True
        if active and active != chat_id and active not in arch:
            if state_dirty:
                self.save_state(state)
            return active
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
        atomic_write_json(self._archived_file(project_dir), arch)
        self.set_active_chat(project_dir, chat_id, state)
        return chat_id

    def _read_chat_meta(self, project_dir: Path, cid: str, fp: Path, titles: dict[str, str]) -> ChatMeta:
        explicit = titles.get(cid, "")
        key = str(fp)
        try:
            st = fp.stat()
            sig = (st.st_mtime_ns, st.st_size, explicit)
        except OSError:
            return ChatMeta(cid, explicit or cid, "", 0, "")
        hit = self._chat_meta_cache.get(key)
        if hit is not None and hit[:3] == sig:
            return hit[3]
        last = self.load_turns(project_dir, chat_id=cid, limit=1)
        title = explicit
        if not title:
            first = self.first_turn(project_dir, cid) if last else None
            title = (headline(first.prompt) or cid)[:52] if first else cid
        updated = (
            last[-1].timestamp
            if last
            else datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(timespec="seconds")
        )
        count = self.turn_count(project_dir, cid) if last else 0
        refused = bool(last) and last[-1].refused
        if refused:
            last = last_answered(lambda n: self.load_turns(project_dir, chat_id=cid, limit=n))
        from rat.ask import reply_preview

        line, asks = reply_preview(last[-1].response) if last else ("", False)
        meta = ChatMeta(cid, title, updated, count, last[-1].agent if last else "", last[-1].model if last else "",
                        line, asks, bool(last) and last[-1].failed, refused, bool(last) and last[-1].capped, st.st_mtime_ns)
        self._chat_meta_cache[key] = (*sig, meta)
        return meta

    def list_archived_chats(self, project_dir: Path) -> list[ChatMeta]:
        """Return archived chats in `project_dir` (most recently archived first)."""
        arch = self._load_archived(project_dir)
        if not arch:
            return []
        titles = self._load_titles(project_dir)
        out: list[ChatMeta] = []
        for cid in reversed(arch):
            fp = self._chat_file(project_dir, cid)
            if fp.is_file():
                out.append(self._read_chat_meta(project_dir, cid, fp, titles))
            elif cid in titles:
                out.append(ChatMeta(cid, titles[cid], "", 0, ""))
        return out

    def export_chat_context(self, project_dir: Path, chat_id: str, max_chars: int = 3200) -> str:
        """Build a compact context block from a chat's ledger + recent turns for cross-chat access."""
        from rat.ledger import render_state_block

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
        atomic_write_json(self._archived_file(project_dir), arch)
        self.set_active_chat(project_dir, restored, state)
        return restored

    def _load_titles(self, project_dir: Path) -> dict[str, str]:
        tf = self._titles_file(project_dir)
        if not tf.is_file():
            return {}
        try:
            d = json.loads(tf.read_text(encoding="utf-8"))
            return {str(k): str(v) for k, v in d.items() if not is_paste_label(str(v))} if isinstance(d, dict) else {}
        except Exception:
            warn("store: unreadable %s", tf)
            return {}

    def _chat_file(self, project_dir: Path, chat_id: str) -> Path:
        safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
        return self._project_dir(project_dir) / f"{safe}.jsonl"

    def _ledger_file(self, project_dir: Path, chat_id: str) -> Path:
        safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
        return self._project_dir(project_dir) / f"{safe}.ledger.json"

    def load_ledger(self, project_dir: Path, chat_id: str = "default"):
        from rat.ledger import load_ledger_events

        return load_ledger_events(self._ledger_file(project_dir, chat_id))

    def append_ledger_events(self, project_dir: Path, new_events, chat_id: str = "default"):
        from rat.ledger import replay_ledger, save_ledger_events

        fp = self._ledger_file(project_dir, chat_id)
        with self._lock, file_lock(fp):  # the background extraction appends while the next turn does
            events = self.load_ledger(project_dir, chat_id)
            if new_events:
                events.extend(new_events)
                save_ledger_events(fp, events)
        return replay_ledger(events)

    def get_session_state(self, project_dir: Path, chat_id: str = "default"):
        from rat.ledger import replay_ledger

        return replay_ledger(self.load_ledger(project_dir, chat_id))

    def list_chats(self, project_dir: Path, include_archived: bool = False) -> list[ChatMeta]:
        pdir = self._project_dir(project_dir)
        if not pdir.is_dir():
            return []
        archived = set() if include_archived else set(self._load_archived(project_dir))
        titles = self._load_titles(project_dir)
        chats: list[ChatMeta] = []
        for fp in pdir.glob("*.jsonl"):
            if fp.name.endswith(".inbox.jsonl"):
                continue
            cid = fp.stem
            if cid in archived:
                continue
            chats.append(self._read_chat_meta(project_dir, cid, fp, titles))
        seen = {c.chat_id for c in chats}
        for cid, title in titles.items():
            if cid not in seen and cid not in archived:
                chats.append(ChatMeta(cid, title, "", 0, ""))
        chats.sort(key=lambda c: c.updated_at, reverse=True)
        return chats

    def create_chat(self, project_dir: Path, state: WakeupState, title: str | None = None) -> str:
        cid = f"c-{uuid.uuid4().hex[:6]}"
        if title and title.strip():
            with file_lock(self._titles_file(project_dir)):
                titles = self._load_titles(project_dir)
                titles[cid] = title.strip()[:60]
                atomic_write_json(self._titles_file(project_dir), titles)
            # An empty turn file dates the chat: a titled chat without one sorted below every other chat until its
            # first reply, so the chat just made with /new "title" was at the bottom of the switcher.
            self._chat_file(project_dir, cid).touch()
        self.set_active_chat(project_dir, cid, state)
        return cid

    def ensure_chat(self, project_dir: Path, chat_id: str, first_prompt: str = "") -> None:
        """Make a chat listable as soon as a turn is sent, not when its first reply is saved.

        Chats are listed from their turn files. Without this, a new chat whose first turn is still running vanished
        from the switcher once you switched away from it.
        """
        with self._lock:
            fp = self._chat_file(project_dir, chat_id)
            if fp.exists():
                return
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.touch()
            line = headline(first_prompt)
            with file_lock(self._titles_file(project_dir)):
                titles = self._load_titles(project_dir)
                if line and chat_id not in titles:
                    titles[chat_id] = line[:52]
                    atomic_write_json(self._titles_file(project_dir), titles)

    def rename_chat(self, project_dir: Path, chat_id: str, new_title: str) -> None:
        with file_lock(self._titles_file(project_dir)):
            titles = self._load_titles(project_dir)
            titles[chat_id] = new_title.strip()[:60]
            atomic_write_json(self._titles_file(project_dir), titles)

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

    def saved_title(self, project_dir: Path, chat_id: str) -> str:
        """The name saved for the chat, "" without one."""
        return self._load_titles(project_dir).get(chat_id, "")

    def get_chat_title(self, project_dir: Path, chat_id: str, turns: list[SessionTurn] | None = None) -> str:
        titles = self._load_titles(project_dir)
        if chat_id in titles:
            return titles[chat_id]
        # `turns` may be only the last few turns; the title comes from the chat's first prompts, read from the head.
        if turns is None or turns:
            for t in self._head_turns(project_dir, chat_id):
                line = headline(t.prompt)
                if line:
                    return line[:40]
        return "new chat" if chat_id.startswith("c-") else chat_id

    def _head_turns(self, project_dir: Path, chat_id: str, limit: int = 20) -> list[SessionTurn]:
        """The first `limit` turns of a chat, read from the top of its file without parsing the rest."""
        fp = self._chat_file(project_dir, chat_id)
        lines: list[str] = []
        try:
            with fp.open("r", encoding="utf-8", errors="ignore", newline="") as fh:
                for raw in fh:
                    if raw.strip():
                        lines.append(raw.rstrip("\r\n"))
                    if len(lines) >= limit:
                        break
        except OSError:
            return []
        return _parse_turns(lines)

    # ── Turns & Conversation IDs ────────────────────────────────────────────

    def load_turns(self, project_dir: Path, chat_id: str = "default", limit: int = 0) -> list[SessionTurn]:
        fp = self._chat_file(project_dir, chat_id)
        if not fp.is_file():
            return []
        if limit > 0:
            # Most callers want the last turn or two; parsing a long chat's every diff for that made each
            # command slower as the chat grew. Read lines from the end until enough of them parse.
            want = limit
            while True:
                lines, whole = tail_lines(fp, want)
                turns = _parse_turns(lines)
                if len(turns) >= limit or whole:
                    return turns[-limit:]
                want *= 2
        return _parse_turns(jsonl_lines(fp.read_text(encoding="utf-8", errors="ignore")))

    def turn_count(self, project_dir: Path, chat_id: str = "default") -> int:
        """Non-empty lines in the chat file, without parsing them."""
        fp = self._chat_file(project_dir, chat_id)
        try:
            with fp.open("rb") as fh:
                return sum(1 for ln in fh if ln.strip())
        except OSError:
            return 0

    def first_turn(self, project_dir: Path, chat_id: str = "default") -> SessionTurn | None:
        fp = self._chat_file(project_dir, chat_id)
        try:
            with fp.open("r", encoding="utf-8", errors="ignore") as fh:
                for ln in fh:
                    turns = _parse_turns([ln])
                    if turns:
                        return turns[0]
        except OSError:
            pass
        return None

    def append_turn(self, project_dir: Path, turn: SessionTurn, chat_id: str = "default") -> Path:
        with self._lock:
            fp = self._chat_file(project_dir, chat_id)
            turn = self._cut_diff(turn, fp)
            line = json.dumps(asdict(turn), ensure_ascii=False)
            if "\n" in line:
                raise ValueError("append_turn serialized line must not contain raw newlines")
            fp.parent.mkdir(parents=True, exist_ok=True)
            while True:
                with fp.open("a", encoding="utf-8") as f:
                    try:
                        import fcntl
                        fcntl.flock(f, fcntl.LOCK_EX)
                    except (ImportError, OSError):
                        pass
                    try:  # slim_chat_file replaced the file while this waited for the lock: append to the new one
                        if os.fstat(f.fileno()).st_ino != fp.stat().st_ino:
                            continue
                    except OSError:
                        pass
                    f.write(line + "\n")
                    f.flush()
                return fp

    # Diffs over MAX_DIFF_BYTES live in raw/ patches: before the cap, one turn could store a 157 MB diff and every
    # read of that chat (a switch, ^O) paid for it.
    _DIFF_CUT = "[diff cut: whole diff in {}]"

    def _diff_patch(self, chat_file: Path, diff: str) -> Path:
        digest = hashlib.sha1(diff.encode("utf-8", "surrogatepass")).hexdigest()[:12]
        return self.cfg.raw_dir / f"diff-{chat_file.parent.name}-{chat_file.stem}-{digest}.patch"

    def _cut_diff(self, turn: SessionTurn, chat_file: Path, max_diff: int | None = None, write: bool = True) -> SessionTurn:
        from rat.worktree import MAX_DIFF_BYTES

        limit = MAX_DIFF_BYTES if max_diff is None else max_diff
        raw = turn.diff.encode("utf-8", "surrogatepass") if turn.diff else b""
        if len(raw) <= limit:
            return turn
        patch = self._diff_patch(chat_file, turn.diff)
        if write:
            patch.parent.mkdir(parents=True, exist_ok=True)
            if not patch.is_file():
                _replace_text(patch, turn.diff)
        mark = self._DIFF_CUT.format(patch)
        head = raw[: max(0, limit - len(mark.encode()) - 2)]
        head = head[: head.rfind(b"\n") + 1] if b"\n" in head else head
        kept = head.decode("utf-8", "ignore") + mark
        from dataclasses import replace as _dc_replace

        return _dc_replace(turn, diff=kept)

    def slim_chat_file(self, path: Path, max_diff: int | None = None, *, dry_run: bool = False) -> int:
        """Move each turn's diff over `max_diff` bytes (default MAX_DIFF_BYTES) to a raw/ patch; the turn keeps the
        diff's head and a last line naming the patch. Rewrites the file atomically under its lock and returns the
        bytes saved (with dry_run, the bytes it would save; nothing is written)."""
        path = Path(path)
        with self._lock, path.open("rb") as f:
            try:
                import fcntl
                fcntl.flock(f, fcntl.LOCK_EX)
            except (ImportError, OSError):
                pass
            old_size = os.fstat(f.fileno()).st_size
            out: list[str] = []
            changed = False
            for raw_line in f:
                line = raw_line.decode("utf-8", "surrogateescape").rstrip("\n")
                try:
                    data = json.loads(line)
                    turn = SessionTurn(**data) if isinstance(data, dict) else None
                except (ValueError, TypeError):
                    turn = None
                if turn is None:
                    out.append(line)
                    continue
                cut = self._cut_diff(turn, path, max_diff, write=not dry_run)
                if cut is turn:
                    out.append(line)
                else:
                    changed = True
                    out.append(json.dumps(asdict(cut), ensure_ascii=False))
            if not changed:
                return 0
            text = "".join(ln + "\n" for ln in out)
            new_size = len(text.encode("utf-8", "surrogateescape"))
            if not dry_run:
                tmp = path.with_name(f"{path.name}.tmp.{os.getpid()}.{threading.get_ident()}")
                try:
                    tmp.write_bytes(text.encode("utf-8", "surrogateescape"))
                    os.replace(tmp, path)
                except BaseException:
                    tmp.unlink(missing_ok=True)
                    raise
            return max(0, old_size - new_size)

    def flow_file(self, project_dir: Path) -> Path:
        """Not *.jsonl: every such file in this folder is a chat."""
        return self._project_dir(project_dir) / "flows.log"

    def append_flow(self, project_dir: Path, chat_id: str, flow, *, tokens: int, check_seconds: float | None,
                    order_max: int = 0) -> None:
        """Keep how one turn went through the graph (a `flow.FlowResult`), one JSON line per turn. `order_max` is the
        token limit of a go-on order."""
        row = {"at": int(time.time()), "chat": chat_id, "end": flow.end, "reason": flow.reason, "changed": flow.changed,
               "tokens": tokens, "check_seconds": check_seconds, "path": [asdict(s) for s in flow.path]}
        if flow.order:
            row["order"] = {"max": order_max, "go_ons": sum(s.node == "go_on" for s in flow.path), "proof": flow.proof}
        with self._lock:
            fp = self.flow_file(project_dir)
            fp.parent.mkdir(parents=True, exist_ok=True)
            with fp.open("a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")  # one short write: lines of two processes do not mix

    def last_flow(self, project_dir: Path, chat_id: str) -> dict | None:
        fp = self.flow_file(project_dir)
        try:
            st = fp.stat()
        except OSError:
            return None
        row = _last_flow_rows(str(fp), st.st_mtime_ns, st.st_size).get(chat_id)
        return dict(row) if row is not None else None

    def _summary_file(self, project_dir: Path, chat_id: str) -> Path:
        safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
        return self._project_dir(project_dir) / f"{safe}.summary.json"

    def get_rolling_summary(self, project_dir: Path, chat_id: str = "default") -> tuple[int, str]:
        """(turns covered, summary text) for turns that have aged out of the prompt window."""
        fp = self._summary_file(project_dir, chat_id)
        if not fp.is_file():
            return 0, ""
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            return int(data.get("covered", 0)), str(data.get("text", ""))
        except (ValueError, TypeError):
            return 0, ""

    def set_rolling_summary(self, project_dir: Path, chat_id: str, covered: int, text: str) -> None:
        with self._lock:
            _replace_text(self._summary_file(project_dir, chat_id),
                          json.dumps({"covered": covered, "text": text}, ensure_ascii=False))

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
            _replace_text(fp, "".join(json.dumps(asdict(t), ensure_ascii=False) + "\n" for t in kept))
            covered, _ = self.get_rolling_summary(project_dir, chat_id=chat_id)
            if covered > len(kept):  # it summarizes turns that are gone; the next turns refold it from scratch
                self._summary_file(project_dir, chat_id).unlink(missing_ok=True)
            # Trim ledger events beyond remaining turn count
            from rat.ledger import save_ledger_events

            with file_lock(self._ledger_file(project_dir, chat_id)):
                evs = [e for e in self.load_ledger(project_dir, chat_id=chat_id) if e.turn <= len(kept)]
                save_ledger_events(self._ledger_file(project_dir, chat_id), evs)
            return popped

    def clear_conversation_ids_for_chat(self, project_dir: Path, state: WakeupState, chat_id: str = "default") -> None:
        pfx = f"{project_slug(project_dir)}:{chat_id}:"
        with self._lock, file_lock(self.cfg.state_file):
            self._pull(state)  # a turn host may have stored an id this process has not seen
            if state.conversation_ids:
                state.conversation_ids = {k: v for k, v in state.conversation_ids.items() if not k.startswith(pfx)}
            if state.conversation_turn_counts:
                state.conversation_turn_counts = {
                    k: v for k, v in state.conversation_turn_counts.items() if not k.startswith(pfx)
                }
            self.save_state(state)

    def clear_conversation_id(self, project_dir: Path, agent: str, state: WakeupState, chat_id: str = "default") -> None:
        """Forget one agent's resumed conversation for this chat (others keep theirs)."""
        key = f"{project_slug(project_dir)}:{chat_id}:{agent}"
        with self._lock, file_lock(self.cfg.state_file):
            self._pull(state)
            (state.conversation_ids or {}).pop(key, None)
            (state.conversation_turn_counts or {}).pop(key, None)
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
        with self._lock, file_lock(self.cfg.state_file):
            self._pull(state)  # counters: add to what other processes counted
            ds = dict(state.diet_stats or {})
            ds[category] = int(ds.get(category) or 0) + int(tokens)
            state.diet_stats = ds
            self.save_state(state)

    def record_diet_event(
        self,
        state: WakeupState,
        *,
        category: str,
        strategy: str,
        label: str,
        original_tokens: int,
        compressed_tokens: int,
        saved_tokens: int,
        language: str = "",
        preview_note: str = "",
    ) -> None:
        if saved_tokens <= 0:
            return
        with self._lock, file_lock(self.cfg.state_file):
            self._pull(state)
            ds = dict(state.diet_stats or {})
            ds[category] = int(ds.get(category) or 0) + int(saved_tokens)
            ds["baseline_input_tokens"] = int(ds.get("baseline_input_tokens") or 0) + max(
                int(original_tokens), int(saved_tokens)
            )
            state.diet_stats = ds
            evs = list(state.diet_events or [])
            evs.append(
                {
                    "id": f"de-{uuid.uuid4().hex[:8]}",
                    "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    "strategy": strategy,
                    "label": label[:96],
                    "original_tokens": max(0, int(original_tokens)),
                    "compressed_tokens": max(0, int(compressed_tokens)),
                    "saved_tokens": max(0, int(saved_tokens)),
                    "language": language,
                    "preview_note": preview_note[:140],
                }
            )
            state.diet_events = evs[-20:]
            self.save_state(state)

    def reset_diet_stats(self, state: WakeupState) -> None:
        with self._lock:
            state.diet_stats = {}
            state.diet_events = []
            self.save_state(state)

def _parse_turns(lines: list[str]) -> list[SessionTurn]:
    turns: list[SessionTurn] = []
    for ln in lines:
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
                    context_tokens=d.get("context_tokens") if isinstance(d.get("context_tokens"), int) else None,
                    unsupported_claims=[str(x) for x in d.get("unsupported_claims") or []],
                    denied=[x for x in d.get("denied") or [] if isinstance(x, dict)],
                    breakdown=(
                        {str(k): int(v) for k, v in d["breakdown"].items() if isinstance(v, int)}
                        if isinstance(d.get("breakdown"), dict)
                        else None
                    ),
                    check_passed=d.get("check_passed") if isinstance(d.get("check_passed"), bool) else None,
                    raw_path=str(d.get("raw_path") or ""),
                    model=str(d.get("model") or ""),
                    turn_diff=d["turn_diff"] if isinstance(d.get("turn_diff"), str) else None,
                    capped=d.get("capped") is True,
                    fresh_thread=d.get("fresh_thread") is True,
                )
            )
        except Exception:
            warn("store: skipped a malformed turn line")
            continue
    return turns
