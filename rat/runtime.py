"""Concurrent per-session execution manager and Option A paragraph stream buffer."""
from __future__ import annotations

import os
import queue
import re
import threading
import time
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Literal, Union

from rat.automode import AUTO, resolve_mode
from rat import lifeline
from rat.log import warn
from rat.outcomes import TurnOutcome

from rat.adapters.base import normalize_tool_verb
from rat.engine import WakeupEngine
from rat.application import RatApplication
from rat.execution_contracts import ExecutionRequest

from rat.intent import expand_file_attachments
from rat.session import QueuedMessage, SessionConfig, SessionManager, session_key
from rat.token_diet import expand_surgical_attachments
from rat.worktree import has_commit


_FENCE_OPEN_RE = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")


def _fence_open(line: str) -> str | None:
    """The marker a line opens a code fence with (``` or ~~~, any longer run too), or None."""
    m = _FENCE_OPEN_RE.match(line.rstrip("\r\n"))
    if m is None:
        return None
    marker, info = m.group(1), m.group(2)
    if marker[0] == "`" and "`" in info:  # ``` inline ``` code is not a fence
        return None
    return marker


def _fence_closes(line: str, marker: str) -> bool:
    """A line closes a fence opened with `marker`: the same character, at least as many, nothing after."""
    s = line.strip()
    return len(s) >= len(marker) and set(s) == {marker[0]}


_INTERNAL_ERRORS = (KeyError, IndexError, AttributeError, TypeError, AssertionError, NameError)


def describe_error(exc: BaseException) -> str:
    """What the user is told when a turn crashes. Never empty: the UI shows nothing for "" (RuntimeError()), and a
    KeyError's own text is just the quoted key."""
    msg = str(exc).strip()
    kind = type(exc).__name__
    if not msg:
        return f"{kind} (no message; the traceback is in rat.log in the state folder)"
    if isinstance(exc, _INTERNAL_ERRORS):
        return f"internal error: {kind}: {msg}"
    return msg


class ParagraphBuffer:
    """Split streaming Markdown deltas into completed paragraphs without breaking code fences."""

    def __init__(self) -> None:
        self._buf: str = ""
        self._fence: str = ""  # marker of the open fence (``` or ~~~ or longer), "" outside one

    @property
    def _in_fence(self) -> bool:
        return bool(self._fence)

    def feed(self, chunk: str) -> list[str]:
        if not chunk:
            return []
        self._buf += chunk
        emitted: list[str] = []

        while "\n" in self._buf:
            if self._fence:
                # Wait for the line that closes this fence (same character, at least as long)
                lines = self._buf.splitlines(keepends=True)
                close_idx: int | None = None
                for idx, ln in enumerate(lines):
                    if idx > 0 and ln.endswith("\n") and _fence_closes(ln, self._fence):
                        close_idx = idx
                        break
                if close_idx is None:
                    break
                block = "".join(lines[: close_idx + 1]).strip()
                self._buf = "".join(lines[close_idx + 1 :])
                self._fence = ""
                if block:
                    emitted.append(block)
                continue

            # Outside fence: check if a fence opens before the next blank-line boundary
            nl2 = self._buf.find("\n\n")
            found = self._find_fence_start(self._buf)
            if found is not None and (nl2 == -1 or found[0] < nl2):
                fence_pos, marker = found
                # Flush prose before the fence if any
                pre = self._buf[:fence_pos].strip()
                if pre:
                    emitted.append(pre)
                self._buf = self._buf[fence_pos:]
                self._fence = marker
                continue

            if nl2 == -1:
                break
            para = self._buf[:nl2].strip()
            self._buf = self._buf[nl2 + 2 :]
            if para:
                emitted.append(para)

        return emitted

    @staticmethod
    def _find_fence_start(text: str) -> tuple[int, str] | None:
        pos = 0
        for ln in text.splitlines(keepends=True):
            if ln.endswith("\n"):
                marker = _fence_open(ln)
                if marker:
                    return pos, marker
            pos += len(ln)
        return None

    def preview_line(self, max_chars: int = 64) -> str:
        for ln in reversed(self._buf.splitlines()):
            s = ln.strip().lstrip("#*-`~> ").strip()
            if s:
                return (s[: max_chars - 1] + "…") if len(s) > max_chars else s
        return ""

    def flush(self) -> str | None:
        txt = self._buf.strip()
        self._buf = ""
        marker, self._fence = self._fence, ""
        if not txt:
            return None
        if marker:
            lines = txt.splitlines()
            # the closing fence may have arrived without its trailing newline
            if not (len(lines) > 1 and _fence_closes(lines[-1], marker)):
                txt = f"{txt}\n{marker}"
        return txt


@dataclass(frozen=True)
class TurnStartedEvent:
    session_key: str
    project_dir: Path
    chat_id: str
    title: str
    prompt: str
    agent: str
    mode: str
    from_queue: bool = False


@dataclass(frozen=True)
class ToolEvent:
    session_key: str
    step: int
    verb: str
    detail: str
    tokens: int
    exact: bool
    elapsed: float
    ins: int = 0
    dels: int = 0


@dataclass(frozen=True)
class ParagraphEvent:
    session_key: str
    markdown_text: str


@dataclass(frozen=True)
class SwitchEvent:
    session_key: str
    old: str
    new: str
    model: str | None = None
    reason: str = ""


@dataclass(frozen=True)
class RouteEvent:
    """The lane and effective model chosen for a turn, emitted before the first token."""
    session_key: str
    agent: str
    model: str = ""


@dataclass(frozen=True)
class AutoContinueEvent:
    """A turn hit its cap and automatically resumed for another round."""
    session_key: str
    round_num: int
    limit: int


@dataclass(frozen=True)
class TurnFinishedEvent:
    session_key: str
    project_dir: Path
    chat_id: str
    title: str
    outcome: TurnOutcome | None
    cancelled: bool
    error: str | None
    had_streamed_output: bool


@dataclass(frozen=True)
class JobEvent:
    """A `rat job` started ("started") or ended ("finished"), so the chat that owns it can say so."""
    session_key: str
    job_id: str
    command: str
    state: str
    detail: str = ""


@dataclass(frozen=True)
class TaskEvent:
    """Progress update from a recursive task node, pushed to the session's event stream."""
    session_key: str
    event_kind: str  # "task", "split", "replan", "conflict", "done"
    goal: str
    depth: int
    status: str  # "pending", "done", "failed", "skipped"
    detail: str = ""
    planned: int = 0
    replaced: bool = False
    failure_kind: str = ""
    plan_kind: str = ""
    quiet: bool = False  # True when caller already rendered output inline (update activity state only)


RuntimeEvent = Union[
    TurnStartedEvent,
    ToolEvent,
    ParagraphEvent,
    SwitchEvent,
    RouteEvent,
    AutoContinueEvent,
    TurnFinishedEvent,
    JobEvent,
    TaskEvent,
]


@dataclass(frozen=True)
class StepRecord:
    step_id: int
    verb: str
    summary: str
    raw_detail: str
    status: Literal["running", "done"]
    elapsed: float


def format_step_phrase(verb: str, summary: str, running: bool) -> str:
    verb = normalize_tool_verb(verb) if verb else "run"
    s = summary.strip()
    if s:
        s = s[0].lower() + s[1:] if len(s) > 1 and s[1].islower() else s
    if verb == "run":
        return f"Running {s}" if running else f"Ran {s}"
    if verb == "read":
        return f"Reading {s}" if running else f"Read {s}"
    if verb in ("edit", "write"):
        return f"Editing {s}" if running else f"Edited {s}"
    if verb == "search":
        return f"Searching {s}" if running else f"Searched {s}"
    if verb == "plan":
        return f"Planning {s}" if running else f"Planned {s}"
    if verb == "delegate":
        return f"Delegating {s}" if running else f"Delegated {s}"
    return (f"Running {verb} {s}" if running else f"Ran {verb} {s}").strip()


@dataclass(frozen=True)
class ActiveRunSnapshot:
    session_key: str
    agent: str
    mode: str
    started_at: float
    tokens: int
    tokens_exact: bool
    step: int
    preview: str
    focus: str = ""
    steps: tuple[StepRecord, ...] = ()
    last_activity_at: float = 0.0
    node: str = ""  # where the turn is in the turn graph


@dataclass
class _ActiveRun:
    session_key: str
    project_dir: Path
    chat_id: str
    title: str
    agent: str
    mode: str
    cancel_event: threading.Event
    started_at: float = field(default_factory=time.monotonic)
    tokens: int = 0
    tokens_exact: bool = False
    step: int = 0
    preview: str = "thinking…"
    node: str = ""
    focus: str = ""
    steps: list[StepRecord] = field(default_factory=list)
    # monotonic time of the last sign of life from the agent (token count, tool, text, step)
    last_activity_at: float = field(default_factory=time.monotonic)
    steer_queue: queue.Queue[str] | None = None
    thread: threading.Thread | None = None
    reserved: bool = False  # placeholder held by submit while the turn is being prepared


class ExecutionManager:
    """Manages concurrent background agent turns across independent sessions."""

    def __init__(self, engine: WakeupEngine, sessions: SessionManager) -> None:
        self.engine = engine
        self.application = RatApplication(engine)
        self.sessions = sessions
        self.event_queue: queue.Queue[RuntimeEvent] = queue.Queue()
        self._lock = threading.RLock()
        self._runs: dict[str, _ActiveRun] = {}
        self._last_errors: dict[str, str] = {}
        self._draining = False
        self._jobs_poller: threading.Thread | None = None
        self._announced_jobs: set[str] = set()
        self._inbox_targets: set[tuple[Path, str]] = set()

    JOB_POLL_SECONDS = 5.0

    def running_jobs(self, project: Path, chat_id: str) -> list[dict]:
        """Jobs this chat started that are still running."""
        from rat import jobs

        jobs_dir = self.engine.cfg.state_dir / "jobs"
        if not jobs_dir.is_dir():
            return []
        rows = jobs.running(jobs_dir, chat_id)
        return [r for r in rows if Path(str(r.get("project") or "")) == project.resolve()]

    def chats_with_running_jobs(self) -> set[str]:
        """Session keys of the chats that started a job still running (they stand by for it)."""
        from rat import jobs

        jobs_dir = self.engine.cfg.state_dir / "jobs"
        if not jobs_dir.is_dir():
            return set()
        out: set[str] = set()
        for r in jobs.running(jobs_dir):
            if int(r.get("owner") or 0) not in (0, os.getpid()) or not r.get("project") or not r.get("chat_id"):
                continue
            out.add(session_key(Path(str(r["project"])), str(r["chat_id"])))
        return out

    def running_job_count(self) -> int:
        """Jobs still running that this process started, across all chats."""
        from rat import jobs

        jobs_dir = self.engine.cfg.state_dir / "jobs"
        if not jobs_dir.is_dir():
            return 0
        return sum(1 for r in jobs.running(jobs_dir) if int(r.get("owner") or 0) in (0, os.getpid()))

    def announce_started_jobs(self) -> int:
        """Tell each chat once that a job it started is now running. Returns how many were announced."""
        from rat import jobs

        jobs_dir = self.engine.cfg.state_dir / "jobs"
        if not jobs_dir.is_dir():
            return 0
        n = 0
        for r in jobs.running(jobs_dir):
            project, chat_id, jid = Path(str(r.get("project") or "")), str(r.get("chat_id") or ""), str(r["id"])
            if not chat_id or jid in self._announced_jobs or not project.is_dir():
                continue
            self._announced_jobs.add(jid)
            self.event_queue.put(JobEvent(session_key(project, chat_id), jid, str(r.get("command") or ""), "started",
                                          str(r.get("log") or "")))
            n += 1
        return n

    def deliver_finished_jobs(self) -> int:
        """Send each finished `rat job` back into the chat that started it, as a new turn (queued while that chat is
        busy). Returns how many were delivered. The agent was told the result arrives as a new message."""
        with self._lock:
            if self._draining:
                return 0
        from rat import jobs

        jobs_dir = self.engine.cfg.state_dir / "jobs"
        if not jobs_dir.is_dir():
            return 0
        sent = 0
        for record in jobs.claim_finished(jobs_dir):
            project = Path(str(record.get("project") or ""))
            chat_id = str(record.get("chat_id") or "")
            if not chat_id or not project.is_dir():
                continue
            try:
                if str(record["id"]) not in self._announced_jobs:  # finished before the next poll: still say it ran
                    self.event_queue.put(JobEvent(session_key(project, chat_id), str(record["id"]),
                                                  str(record.get("command") or ""), "started", str(record.get("log") or "")))
                self.event_queue.put(JobEvent(session_key(project, chat_id), str(record["id"]),
                                              str(record.get("command") or ""), "finished", jobs.result_message(record).split("\n", 1)[0]))
                self.submit(project, chat_id, jobs.result_message(record))
                sent += 1
            except Exception:
                warn("runtime: finished job %s not delivered", record.get("id"))
        return sent

    def register_inbox_target(self, project_dir: Path, chat_id: str) -> None:
        """Mark `(project_dir, chat_id)` as owned by this process so its `/send` inbox drains here."""
        with self._lock:
            self._inbox_targets.add((project_dir.resolve(), chat_id))

    def deliver_inbox_messages(self) -> int:
        """Pop and submit at most one pending `/send` inbox message per idle chat owned by this process."""
        with self._lock:
            if self._draining:
                return 0
            targets = list(self._inbox_targets)
        from rat import inbox
        sent = 0
        for proj, cid in targets:
            skey = session_key(proj, cid)
            if self.is_running(skey):
                continue
            msg = inbox.pop_next(self.engine.store, proj, cid)
            if msg is None:
                continue
            try:
                self.submit(proj, cid, inbox.format_incoming(msg))
                sent += 1
            except Exception:
                warn("runtime: inbox message %s not delivered", msg.get("id"))
        return sent

    def start_job_delivery(self) -> None:
        """Poll for finished jobs in the background while this process runs (the shell calls this once)."""
        if self._jobs_poller is not None:
            return

        def _loop() -> None:
            while True:
                time.sleep(self.JOB_POLL_SECONDS)
                try:
                    self.announce_started_jobs()
                    self.deliver_finished_jobs()
                    self.deliver_inbox_messages()
                except Exception:
                    warn("runtime: job delivery failed")

        self._jobs_poller = threading.Thread(target=_loop, name="rat-jobs", daemon=True)
        self._jobs_poller.start()

    def is_running(self, skey: str) -> bool:
        with self._lock:
            return skey in self._runs

    def has_live_steer(self, skey: str) -> bool:
        with self._lock:
            run = self._runs.get(skey)
            return bool(run is not None and run.steer_queue is not None and run.thread is not None and run.thread.is_alive())

    def working_count(self) -> int:
        with self._lock:
            return len(self._runs)

    def snapshots(self) -> list[ActiveRunSnapshot]:
        """Every working chat, oldest first."""
        with self._lock:
            keys = list(self._runs)
        snaps = [s for s in (self.get_snapshot(k) for k in keys) if s is not None]
        return sorted(snaps, key=lambda s: s.started_at)

    def get_snapshot(self, skey: str) -> ActiveRunSnapshot | None:
        with self._lock:
            r = self._runs.get(skey)
            if r is None:
                return None
            return ActiveRunSnapshot(
                session_key=r.session_key,
                agent=r.agent,
                mode=r.mode,
                started_at=r.started_at,
                tokens=r.tokens,
                tokens_exact=r.tokens_exact,
                step=r.step,
                preview=r.preview,
                focus=r.focus,
                steps=tuple(r.steps),
                last_activity_at=r.last_activity_at,
                node=r.node,
            )

    def active_statuses(self) -> dict[str, tuple[str, str]]:
        with self._lock:
            out: dict[str, tuple[str, str]] = {
                k: ("error", msg) for k, msg in self._last_errors.items()
            }
            for k, r in self._runs.items():
                out[k] = ("running", r.preview)
            return out

    def submit(
        self,
        project_dir: Path,
        chat_id: str,
        prompt: str,
        config: SessionConfig | None = None,
        use_worktree: bool = False,
        split: tuple[str, str] | None = None,
        bypass_diet: bool = False,
        bypass_budget: bool = False,
    ) -> tuple[Literal["started", "queued"], QueuedMessage | None, list[tuple[Path, int, bool]]]:
        """Start a turn, or queue it behind the running one. `split=(planner, editor)` runs it as /split."""
        from rat.prompt_cache import deduplicate_attachment_blocks
        from rat.token_diet import is_diet_bypassed

        proj = project_dir.resolve()
        skey = session_key(proj, chat_id)
        cfg = config or self.sessions.get_config(proj, chat_id)
        self.engine.store.ensure_chat(proj, chat_id, prompt)
        self.register_inbox_target(proj, chat_id)
        self.start_job_delivery()  # a turn may start `rat job run`: its result comes back while this process runs

        # Auto mode is resolved for real in _start_turn; resolve it here too so two auto chats that both build in one
        # repo still get worktree isolation.
        eff_mode = resolve_mode(prompt, cfg.mode) if cfg.mode == AUTO else cfg.mode
        # Isolating a second build needs a commit to branch from; a fresh `git init` has none, and the turn failed.
        can_isolate = not use_worktree and eff_mode == "build" and (proj / ".git").exists() and has_commit(proj) is not False
        with self._lock:
            if self._draining or skey in self._runs:  # draining for sleep, or a /bg on a busy chat: queue it
                qmsg = self.sessions.enqueue(proj, chat_id, prompt, config=cfg, use_worktree=use_worktree)
                return "queued", qmsg, []
            if can_isolate:
                for other_k, other_r in self._runs.items():
                    if other_k != skey and other_r.project_dir == proj and other_r.mode == "build":
                        use_worktree = True
                        break
            # Hold the slot now: the prep below is slow, and a second submit on this chat must queue behind us.
            reserved = self._reserve(skey, proj, chat_id, cfg, eff_mode)

        try:
            eff_bypass = is_diet_bypassed(self.sessions.state, bypass_turn=bypass_diet)
            surg = expand_surgical_attachments(prompt, proj, bypass_diet=eff_bypass)
            expanded, attached = surg.expanded_prompt, surg.attached
            for ev in surg.events:
                self.engine.store.record_diet_event(
                    self.sessions.state,
                    category=str(ev.get("category") or "slice_saved_tokens"),
                    strategy=str(ev.get("strategy") or "code_slice"),
                    label=str(ev.get("label") or "attachment"),
                    original_tokens=int(ev.get("original_tokens") or 0),
                    compressed_tokens=int(ev.get("compressed_tokens") or 0),
                    saved_tokens=int(ev.get("saved_tokens") or 0),
                    language=str(ev.get("language") or ""),
                    preview_note=str(ev.get("preview_note") or ""),
                )
            if not surg.events and surg.tokens_saved > 0:
                self.engine.store.record_diet_savings(self.sessions.state, "slice_saved_tokens", surg.tokens_saved)

            turn_num = len(self.engine.store.load_turns(proj, chat_id=chat_id)) + 1
            from rat import subchat

            window = subchat.profile_for(self.engine.store, proj, chat_id).recent_window
            dedup = deduplicate_attachment_blocks(
                skey, expanded, turn_index=turn_num, bypass=eff_bypass, max_turn_gap=window
            )
            expanded = dedup.text
            if dedup.saved_tokens > 0:
                self.engine.store.record_diet_event(
                    self.sessions.state,
                    category="dedup_saved_tokens",
                    strategy="cache_dedup",
                    label=", ".join(dedup.deduped_labels[:2]) or "duplicate attachment",
                    original_tokens=dedup.saved_tokens + 24,
                    compressed_tokens=24,
                    saved_tokens=dedup.saved_tokens,
                    preview_note="unchanged attachment replaced with SHA back-reference",
                )

            self._start_turn(
                proj,
                chat_id,
                prompt,
                expanded,
                cfg,
                use_worktree=use_worktree,
                from_queue=False,
                split=split,
                bypass_diet=eff_bypass,
                bypass_budget=bypass_budget,
            )
        except BaseException:
            self._release(skey, reserved)
            raise
        return "started", None, attached

    def _reserve(self, skey: str, proj: Path, chat_id: str, cfg: SessionConfig, mode: str) -> _ActiveRun:
        """Placeholder run that marks the chat busy until _start_turn replaces it. Caller holds self._lock."""
        run = _ActiveRun(session_key=skey, project_dir=proj, chat_id=chat_id, title=chat_id[:8],
                         agent=cfg.agent or "", mode=mode, cancel_event=threading.Event(), reserved=True)
        self._runs[skey] = run
        return run

    def _release(self, skey: str, run: _ActiveRun) -> None:
        """Drop `run` from the table only if it is still the one registered for skey (a newer run may have replaced it)."""
        with self._lock:
            if self._runs.get(skey) is run:
                del self._runs[skey]

    def steer(
        self,
        project_dir: Path,
        chat_id: str,
        prompt: str,
        config: SessionConfig | None = None,
        bypass_diet: bool = False,
    ) -> Literal["steered_live", "stop_and_steer", "started"]:
        """Steer an active run: inject via live Claude stream-json if open, else stop cleanly and resume immediately."""
        proj = project_dir.resolve()
        skey = session_key(proj, chat_id)
        cfg = config or self.sessions.get_config(proj, chat_id)
        self.engine.store.ensure_chat(proj, chat_id, prompt)

        with self._lock:
            run = self._runs.get(skey)
            if (
                run is not None
                and run.steer_queue is not None
                and run.thread is not None
                and run.thread.is_alive()
                and not run.cancel_event.is_set()
            ):
                run.steer_queue.put(prompt)
                run.last_activity_at = time.monotonic()
                run.preview = f"steer: {prompt.strip().splitlines()[0][:48]}"
                return "steered_live"
            had_active = run is not None

        if had_active:
            self.cancel_session(skey, join_timeout=2.0)
            self._release(skey, run)

        self.submit(proj, chat_id, prompt, config=cfg, bypass_diet=bypass_diet)
        return "stop_and_steer" if had_active else "started"

    def drain_next_queued(self, project_dir: Path, chat_id: str) -> bool:
        proj = project_dir.resolve()
        skey = session_key(proj, chat_id)
        with self._lock:
            if self._draining or skey in self._runs:
                return False
            qmsg = self.sessions.pop_next_queued(proj, chat_id)
            if qmsg is None:
                return False
            cfg = SessionConfig(agent=qmsg.agent, model=qmsg.model, mode=qmsg.mode, effort=qmsg.effort)
            reserved = self._reserve(skey, proj, chat_id, cfg, cfg.mode)
        try:
            expanded, _ = expand_file_attachments(qmsg.prompt, proj)
            self._start_turn(proj, chat_id, qmsg.prompt, expanded, cfg, use_worktree=qmsg.use_worktree, from_queue=True)
        except BaseException:
            self._release(skey, reserved)
            raise
        return True

    def _start_turn(
        self,
        project_dir: Path,
        chat_id: str,
        raw_prompt: str,
        expanded_prompt: str,
        cfg: SessionConfig,
        *,
        use_worktree: bool,
        from_queue: bool,
        split: tuple[str, str] | None = None,
        bypass_diet: bool = False,
        bypass_budget: bool = False,
    ) -> None:
        skey = session_key(project_dir, chat_id)
        if cfg.mode == AUTO:  # resolve once so every layer below sees a concrete mode
            cfg = replace(cfg, mode=resolve_mode(expanded_prompt, cfg.mode))
        recent_t = self.engine.store.load_turns(project_dir, chat_id=chat_id, limit=5)
        has_cloud_t = any(t.agent not in ("ollama", "handoff") for t in recent_t)
        title = self.engine.store.get_chat_title(project_dir, chat_id, turns=recent_t) or chat_id[:8]
        try:
            dec = self.engine.choose_agent(
                prompt=expanded_prompt,
                preferred=cfg.agent,
                allow_local_triage=not has_cloud_t,
            )
        except (RuntimeError, ValueError) as exc:
            # No agent CLI, or a pinned lane that is gone: a turn error the UI shows, not a crash of the shell.
            err = describe_error(exc)
            with self._lock:
                held = self._runs.get(skey)
                if held is not None and held.reserved:
                    del self._runs[skey]
                self._last_errors[skey] = err[:80]
            self.event_queue.put(TurnFinishedEvent(
                session_key=skey, project_dir=project_dir, chat_id=chat_id, title=title, outcome=None,
                cancelled=False, error=err, had_streamed_output=False,
            ))
            return
        with self._lock:
            prev = self._runs.get(skey)
        # A cancel that arrived while the slot was only reserved must reach the real run.
        cancel_ev = prev.cancel_event if prev is not None and prev.reserved else threading.Event()
        use_live_steer = (
            dec.agent in ("claude", "claude_code")
            and os.environ.get("RAT_CLAUDE_STREAM_INPUT", "1") != "0"
        )
        steer_q: queue.Queue[str] | None = queue.Queue() if use_live_steer else None
        run = _ActiveRun(
            session_key=skey,
            project_dir=project_dir,
            chat_id=chat_id,
            title=title,
            agent=dec.agent,
            mode=cfg.mode,
            cancel_event=cancel_ev,
            steer_queue=steer_q,
        )
        with self._lock:
            self._last_errors.pop(skey, None)
            self._runs[skey] = run

        self.event_queue.put(
            TurnStartedEvent(
                session_key=skey,
                project_dir=project_dir,
                chat_id=chat_id,
                title=title,
                prompt=raw_prompt,
                agent=dec.agent,
                mode=cfg.mode,
                from_queue=from_queue,
            )
        )

        def _worker() -> None:
            pbuf = ParagraphBuffer()
            had_streamed = False
            outcome: TurnOutcome | None = None
            err_msg: str | None = None

            def _on_progress(tok_n: int, exact: bool, step_i: int) -> None:
                with self._lock:
                    run.last_activity_at = time.monotonic()
                    run.tokens = tok_n
                    run.tokens_exact = exact
                    run.step = step_i

            def _on_tool(
                step_i: int, verb: str, detail: str, tok_n: int, exact: bool, el: float,
                ins: int = 0, dels: int = 0,
            ) -> None:
                nonlocal had_streamed
                if cancel_ev.is_set():
                    return
                verb = normalize_tool_verb(verb)
                flushed = pbuf.flush()
                if flushed:
                    had_streamed = True
                    self.event_queue.put(ParagraphEvent(skey, flushed))
                with self._lock:
                    run.last_activity_at = time.monotonic()
                    run.tokens = tok_n
                    run.tokens_exact = exact
                    run.step = step_i
                    run.preview = f"{verb} {detail}".strip() or verb
                self.event_queue.put(ToolEvent(skey, step_i, verb, detail, tok_n, exact, el, ins=ins, dels=dels))

            def _on_delta(chunk: str) -> None:
                nonlocal had_streamed
                if cancel_ev.is_set() or not chunk:
                    return
                completed = pbuf.feed(chunk)
                prev = pbuf.preview_line()
                with self._lock:
                    run.last_activity_at = time.monotonic()
                    if prev:
                        run.preview = prev
                for para in completed:
                    had_streamed = True
                    self.event_queue.put(ParagraphEvent(skey, para))

            def _on_step(step_id: int, verb: str, h_sum: str, r_det: str, st_state: str, tok_n: int, exact: bool, el: float) -> None:
                if cancel_ev.is_set():
                    return
                norm_v = normalize_tool_verb(verb) if verb and verb != "focus" else verb
                with self._lock:
                    run.last_activity_at = time.monotonic()
                    run.tokens = tok_n
                    run.tokens_exact = exact
                    run.step = step_id
                    if verb == "focus" and h_sum:
                        run.focus = h_sum
                        return
                    status: Literal["running", "done"] = "done" if st_state == "DONE" else "running"
                    for idx_s, existing in enumerate(run.steps):
                        if existing.step_id == step_id:
                            run.steps[idx_s] = StepRecord(
                                step_id=step_id,
                                verb=norm_v or existing.verb,
                                summary=h_sum or existing.summary,
                                raw_detail=r_det or existing.raw_detail,
                                status=status,
                                elapsed=el,
                            )
                            break
                    else:
                        if verb:
                            run.steps.append(StepRecord(step_id, norm_v, h_sum, r_det, status, el))

            try:
                def _on_application_event(event) -> None:
                    data = event.data
                    if event.type == "delta":
                        _on_delta(str(data.get("text") or ""))
                    elif event.type == "progress":
                        _on_progress(int(data.get("tokens") or 0), bool(data.get("exact")), int(data.get("step") or 0))
                    elif event.type == "tool":
                        _on_tool(int(data.get("step") or 0), str(data.get("verb") or ""),
                                 str(data.get("detail") or ""), int(data.get("tokens") or 0),
                                 bool(data.get("exact")), float(data.get("elapsed") or 0),
                                 ins=int(data.get("ins") or 0), dels=int(data.get("dels") or 0))
                    elif event.type == "switch" and not cancel_ev.is_set():
                        self.event_queue.put(SwitchEvent(skey, str(data.get("old") or ""), str(data.get("new") or ""),
                                                         data.get("model"), str(data.get("reason") or "")))
                    elif event.type == "route" and not cancel_ev.is_set():
                        r_agent = str(data.get("agent") or "")
                        r_model = str(data.get("model") or "")
                        if r_agent:
                            with self._lock:
                                run.agent = r_agent
                            self.event_queue.put(RouteEvent(skey, r_agent, r_model))
                    elif event.type == "node":
                        with self._lock:
                            run.node, run.last_activity_at = str(data.get("node") or ""), time.monotonic()
                    elif event.type == "auto_continue" and not cancel_ev.is_set():
                        flushed = pbuf.flush()
                        if flushed:
                            self.event_queue.put(ParagraphEvent(skey, flushed))
                        self.event_queue.put(
                            AutoContinueEvent(skey, int(data.get("round") or 1), int(data.get("limit") or 1))
                        )
                    elif event.type == "step":
                        _on_step(int(data.get("step_id") or 0), str(data.get("verb") or ""),
                                 str(data.get("summary") or ""), str(data.get("detail") or ""),
                                 str(data.get("status") or ""), int(data.get("tokens") or 0),
                                 bool(data.get("exact")), float(data.get("elapsed") or 0))
                response = self.application.execute(
                    ExecutionRequest(
                        operation="chat_turn", prompt=expanded_prompt, workdir=project_dir,
                        chat_id=chat_id, state=self.sessions.state, pinned_agent=cfg.agent,
                        model=cfg.model, effort=cfg.effort, mode=cfg.mode,
                        bypass_diet=bypass_diet, bypass_budget=bypass_budget, use_worktree=use_worktree,
                        cancel_event=cancel_ev, steer_queue=steer_q, split=split,
                    ),
                    on_event=_on_application_event,
                )
                outcome = response.native_result
                if outcome.worktree_path is not None and outcome.result.diff.strip():
                    self.sessions.set_last_worktree(
                        project_dir, chat_id, outcome.worktree_path, outcome.worktree_branch or "", outcome.result.diff
                    )
            except Exception as exc:
                err_msg = describe_error(exc)
                warn("runtime: turn %s failed", skey)
            finally:
                tail = pbuf.flush()
                if tail and not cancel_ev.is_set():
                    had_streamed = True
                    self.event_queue.put(ParagraphEvent(skey, tail))

                cancelled = cancel_ev.is_set()
                with self._lock:
                    if self._runs.get(skey) is run:
                        del self._runs[skey]
                    if err_msg:
                        self._last_errors[skey] = err_msg[:80]

                try:  # a failure here must not keep TurnFinishedEvent from the UI
                    self._deliver_subchat_result(project_dir, chat_id, title, outcome, err_msg, cancelled=cancelled)
                except Exception:
                    warn("runtime: subchat result for %s not delivered", skey)

                self.event_queue.put(
                    TurnFinishedEvent(
                        session_key=skey,
                        project_dir=project_dir,
                        chat_id=chat_id,
                        title=title,
                        outcome=outcome,
                        cancelled=cancelled,
                        error=err_msg,
                        had_streamed_output=had_streamed,
                    )
                )

                # Auto-drain next queued message ONLY on clean completion. A /bg turn counts too: its edits wait
                # in their own worktree, and a message queued behind it otherwise never started.
                if (
                    not cancelled
                    and err_msg is None
                    and outcome is not None
                    and outcome.result.exit_code == 0
                ):
                    self.drain_next_queued(project_dir, chat_id)

        t = threading.Thread(target=lifeline.run_owned(skey, _worker), daemon=True)
        run.thread = t
        t.start()

    def _deliver_subchat_result(
        self,
        project_dir: Path,
        chat_id: str,
        title: str,
        outcome: TurnOutcome | None,
        err_msg: str | None,
        cancelled: bool = False,
    ) -> None:
        """When a subchat's turn ends, add its short result card to the parent as a turn.

        A cancelled subchat gets a card too, or the parent waits for a result that never comes."""
        from rat import subchat
        from rat.store import SessionTurn

        store = self.engine.store
        parent_id = subchat.parent_of(store, project_dir, chat_id)
        if not parent_id:
            return
        ok = not cancelled and err_msg is None and outcome is not None and outcome.result.exit_code == 0
        text = outcome.response_text if outcome is not None else ""
        head: str | None = None
        # The parent's agent trusts this card: a run the verifier rejected or the project check failed is not "done".
        verdict = getattr(outcome, "verdict", None) if outcome is not None else None
        chk = getattr(outcome, "check", None) if outcome is not None else None
        why = ""
        if verdict is not None and (verdict.status == "rejected" or (chk is not None and not chk.passed)):
            ok, why = False, verdict.summary
        if outcome is not None and getattr(outcome.result, "stopped_reason", "") == "turn_cap":
            ok, head = False, "stopped at its cap"
        if cancelled:
            card = subchat.result_card(chat_id, title, "cancelled before it finished", False, head="cancelled")
        else:
            body = text or (err_msg or "")
            card = subchat.result_card(chat_id, title, f"{why}\n\n{body}" if why else body, ok, head=head)
        task = subchat.load_links(store, project_dir).get(chat_id, {}).get("task", "")
        store.append_turn(
            project_dir,
            SessionTurn.make(subchat.SUBCHAT_AGENT, f"/sub {task}".strip(), card, "ok" if ok else "failed"),
            chat_id=parent_id,
        )
        subchat.set_status(store, project_dir, chat_id, "cancelled" if cancelled else ("done" if ok else "failed"))

    def cancel_session(self, skey: str, join_timeout: float = 1.5) -> bool:
        with self._lock:
            run = self._runs.get(skey)
            if run is None:
                return False
            run.cancel_event.set()
            t = run.thread
        if t is not None and t.is_alive():
            t.join(timeout=join_timeout)
        return True

    def submit_race(self, project_dir: Path, chat_id: str, agents: list[str], prompt: str) -> bool:
        """Start a race on this chat; False (nothing started) while the chat already has a turn running."""
        proj = project_dir.resolve()
        skey = session_key(proj, chat_id)
        title = self.engine.store.get_chat_title(proj, chat_id) or chat_id[:8]
        cancel_ev = threading.Event()
        run = _ActiveRun(
            session_key=skey,
            project_dir=proj,
            chat_id=chat_id,
            title=title,
            agent=",".join(agents),
            mode="race",
            cancel_event=cancel_ev,
            focus=f"racing {', '.join(agents)}",
        )
        with self._lock:
            if self._draining or skey in self._runs:  # replacing the running turn's entry would hide it from /cancel
                return False
            self._runs[skey] = run
        self.event_queue.put(TurnStartedEvent(skey, proj, chat_id, title, prompt, run.agent, "race", False))

        def _race_worker() -> None:
            winner: TurnOutcome | None = None
            err_msg: str | None = None
            try:
                response = self.application.execute(
                    ExecutionRequest(operation="race", prompt=prompt, workdir=proj, race_agents=tuple(agents),
                                     cancel_event=cancel_ev)
                )
                _outcomes, winner = response.native_result
                # The winner's edits wait in its worktree; the card offers /apply, which reads this record.
                if winner is not None and winner.worktree_path is not None and winner.result.diff.strip():
                    self.sessions.set_last_worktree(
                        proj, chat_id, winner.worktree_path, winner.worktree_branch or "", winner.result.diff
                    )
            except Exception as exc:
                err_msg = describe_error(exc)
                warn("runtime: race %s failed", skey)
            finally:
                self._release(skey, run)
                self.event_queue.put(
                    TurnFinishedEvent(skey, proj, chat_id, title, winner, cancel_ev.is_set(), err_msg, False)
                )

        t = threading.Thread(target=lifeline.run_owned(skey, _race_worker), daemon=True)
        run.thread = t
        t.start()
        return True

    def drain_all(
        self,
        timeout_s: float = 30.0,
        join_timeout: float = 1.5,
        on_tick=None,
    ) -> tuple[list[dict], list[dict]]:
        """Stop starting new/queued turns, wait up to `timeout_s` for active runs to finish, then cancel any left.

        Returns `(drained, interrupted)` lists of run snapshots.
        """
        def _snap(r: _ActiveRun) -> dict:
            return {
                "session_key": r.session_key,
                "project": str(r.project_dir),
                "chat_id": r.chat_id,
                "title": r.title,
                "agent": r.agent,
                "mode": r.mode,
            }

        with self._lock:
            self._draining = True
            seen: dict[str, dict] = {k: _snap(r) for k, r in self._runs.items()}

        deadline = time.monotonic() + max(0.0, timeout_s)
        while True:
            with self._lock:
                for k, r in self._runs.items():
                    seen.setdefault(k, _snap(r))
                alive = len(self._runs)
            if alive == 0:
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            if on_tick is not None:
                on_tick(alive, remaining)
            time.sleep(min(0.15, remaining))

        with self._lock:
            for k, r in self._runs.items():
                seen.setdefault(k, _snap(r))
            still_running = set(self._runs.keys())

        self.cancel_all(join_timeout=join_timeout)

        drained = [info for k, info in seen.items() if k not in still_running]
        interrupted = [info for k, info in seen.items() if k in still_running]
        return drained, interrupted

    def cancel_all(self, join_timeout: float = 1.5) -> None:
        with self._lock:
            runs = list(self._runs.values())
        for r in runs:
            r.cancel_event.set()
        for r in runs:
            if r.thread is not None and r.thread.is_alive():
                r.thread.join(timeout=join_timeout)
        try:
            self.engine.warm_pool.close_all()
        except Exception:
            warn("runtime: warm_pool.close_all failed")
        try:
            from rat.watcher import get_watch_manager

            get_watch_manager().stop_all()
        except Exception:
            warn("runtime: watcher stop_all failed")
