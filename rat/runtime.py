"""Concurrent per-session execution manager and Option A paragraph stream buffer."""
from __future__ import annotations

import os
import queue
import re
import signal
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import TYPE_CHECKING, Callable, Literal, Union

from rat.automode import AUTO, resolve_mode
from rat import lifeline
from rat.log import warn
from rat.outcomes import TurnOutcome

from rat.adapters.base import normalize_tool_verb
from rat.engine import WakeupEngine
from rat.application import RatApplication
from rat.execution_contracts import ExecutionRequest

from rat.intent import expand_file_attachments
from rat.jsonio import read_json_dict
from rat.session import QueuedMessage, SessionConfig, SessionManager, session_key
from rat.store import project_slug
from rat.turn_spec import spec_path_for
from rat.token_diet import expand_surgical_attachments

if TYPE_CHECKING:
    from rat.turn_spec import TurnSpec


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
    live_steer: bool = False  # the agent reads steer messages while it runs (claude stream-json input)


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
    """The turn makes another round by itself: its run hit the cap, or a go-on order has a safe step left."""
    session_key: str
    round_num: int
    limit: int
    why: str = "hit turn cap"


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
    proposed_rule: dict | None = None  # a `rat.rules.Rule`, made from the user's correction: the shell offers to keep it


@dataclass(frozen=True)
class ChatNote:
    """One faint line RAT tells a chat about the smaller chats it opened."""
    session_key: str
    text: str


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


@dataclass(frozen=True)
class ProgressEvent:
    """Live numbers of a running turn for the dock: tokens, step, the line being written, the focus. Never shown in
    the transcript; empty preview or focus keeps the last one."""
    session_key: str
    tokens: int
    exact: bool
    step: int
    preview: str = ""
    focus: str = ""
    node: str = ""  # where the turn is in the turn graph; a field, so a shell running older code skips it


@dataclass(frozen=True)
class StepEvent:
    """A step of the turn's plan started or finished (the dock's step list)."""
    session_key: str
    record: "StepRecord"


RuntimeEvent = Union[
    TurnStartedEvent,
    ProgressEvent,
    StepEvent,
    ToolEvent,
    ParagraphEvent,
    SwitchEvent,
    RouteEvent,
    AutoContinueEvent,
    TurnFinishedEvent,
    JobEvent,
    ChatNote,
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
    live_steer: bool = False  # the agent reads steer messages while it runs
    steer_path: Path | None = None  # steer messages for the turn, one JSON line each
    host_pid: int = 0  # the turn's host process; 0 when it runs on a thread here
    host_gone: bool = False  # adopted after its host had already ended
    thread: threading.Thread | None = None  # tails the turn's event file
    reserved: bool = False  # placeholder held by submit while the turn is being prepared
    use_worktree: bool = False  # /bg: its edits stay out of the repo, so nobody waits for it
    steered: bool = False  # stopped by a steer: the message that replaces it takes over the repo


HOST_GONE = "turn process ended without a result"


def _repo_of(folder: Path) -> Path:
    """The repo a folder belongs to (a worktree is its own), or the folder itself outside git. Reads no git."""
    return next((p for p in (folder, *folder.parents) if (p / ".git").exists()), folder)


def _pid_alive(pid: int) -> bool:
    try:
        # A host this process started and nobody reaped (a /reload's execv drops the reaper thread) is a zombie that
        # still answers kill(pid, 0): reap it here.
        ended, _ = os.waitpid(pid, os.WNOHANG)
        if ended:
            return False
        return True
    except ChildProcessError:
        pass  # not our child: ask the system
    except OSError:
        pass
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _signal_host(pid: int, sig: int = signal.SIGTERM) -> None:
    try:
        os.killpg(pid, sig)  # the host leads its own session and group
    except OSError:
        try:
            os.kill(pid, sig)
        except OSError:
            pass


class ExecutionManager:
    """Manages concurrent background agent turns across independent sessions."""

    def __init__(self, engine: WakeupEngine, sessions: SessionManager, *, hosts: bool = False) -> None:
        """`hosts`: run each turn in its own process (the shell), so it outlives a /reload or a crash of this one."""
        self.engine = engine
        self.hosts = hosts
        self.turns_dir = engine.cfg.state_dir / "turns"
        self.application = RatApplication(engine)
        self.sessions = sessions
        self.event_queue: queue.Queue[RuntimeEvent] = queue.Queue()
        self._lock = threading.RLock()
        self._runs: dict[str, _ActiveRun] = {}
        self._last_errors: dict[str, str] = {}
        self._draining = False
        self._jobs_poller: threading.Thread | None = None
        self._announced_jobs: set[str] = set()
        self._missing_children: set[str] = set()
        # Queued messages that start by themselves once their repo is free. Kept in memory only: after a restart an old
        # message waits for the person, like the rest of the queue.
        self._waiting: set[str] = set()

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
        """Session keys of the chats that stand by for a job still running, or for a smaller chat they opened."""
        from rat import children, jobs

        out: set[str] = set()
        for fp in self.engine.cfg.sessions_dir.glob("*/_subchats.json"):
            out |= {f"{fp.parent.name}:{parent}" for parent in children.waiting_parents(read_json_dict(fp))}
        jobs_dir = self.engine.cfg.state_dir / "jobs"
        if not jobs_dir.is_dir():
            return out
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

    def running_in(self, project: Path) -> bool:
        """Is any chat of this project working?"""
        with self._lock:
            return any(r.project_dir == project for r in self._runs.values())

    def run_children(self, only: Path | None = None) -> None:
        """Start the next chats that agents opened, and wake each chat whose children have all ended. `only`: in this
        one project."""
        with self._lock:
            if self._draining:
                return
        from rat.children import with_copies

        store = self.engine.store
        for fp in (self.engine.cfg.sessions_dir.glob("*/_subchats.json") if only is None
                   else [store._project_dir(p) / "_subchats.json" for p in with_copies(store, only)]):
            try:
                self._run_children_of(fp)
            except Exception:
                warn("runtime: smaller chats of %s not run", fp.parent.name)

    def _run_children_of(self, links_file: Path) -> None:
        from rat import across, children, subchat

        store = self.engine.store
        links = read_json_dict(links_file)
        project = next((Path(str(link["project"])) for link in links.values()
                        if children.by_agent(link) and not link.get("told")), None)
        if project is None or not project.is_dir():
            return
        with children.editing(store, project) as links:
            children.drop_stale(links)
            children.skip_over_cap(store, project, links)
            for cid, link in links.items():
                if children.by_agent(link) and link["status"] == "running" and children.is_mine(link):
                    self._note_lost(children.folder_of(project, link), cid, link)
            for link in links.values():
                if children.by_agent(link) and link["status"] in children.SETTLED and not link.get("noted"):
                    link["noted"] = True
                    if link.get("in"):
                        across.commit_done(link)
                    self._note_child(project, link, link["status"])
            wake = {p: children.wake_message(links, p, across.wake_note(links, p)) for p in children.finished_parents(links)
                    if not self.is_running(session_key(project, p))}
            for parent in wake:
                for link in links.values():
                    if children.by_agent(link) and link["parent"] == parent:
                        link["told"] = True
                if children.by_agent(links.get(parent)):
                    links[parent]["status"] = "running"
            start = [] if wake else children.to_start(links)
            if start and children.starts_need_folder(links, start) and self.running_in(project):
                start = [c for c in start if links[c].get("in") or links[c].get("worktree")]
            for child in start:
                links[child]["status"] = "running"
                self._note_child(project, links[child], "started")
                from rat.agents import on_child_status

                on_child_status(store, project, child, "running")
        for parent, message in wake.items():
            children.goes_on(store, links, parent)
            self.submit(project, parent, message)
        for child in start:
            try:
                cfg = self.sessions.get_config(project, links[child]["parent"])
                cfg = replace(cfg, mode="build") if cfg.mode == AUTO else cfg
                folder = children.folder_of(project, links[child])
                self.sessions.set_config(folder, child, cfg, as_default=False)
                self.submit(folder, child, subchat.subchat_framing(links[child]["task"]), config=cfg,
                            use_worktree=bool(links[child].get("worktree")))
            except Exception:  # the others still start; this one is noted as lost (_note_lost)
                warn("runtime: smaller chat %s not started", child)
        self.deliver_agent_mail(project)

    def _note_child(self, project: Path, link: dict, how: str) -> None:
        from rat.children import name_of

        from rat.agents import activity_from_task, present

        name = name_of(str(link["task"]))[:60]
        doing = activity_from_task(name, str(link["task"])) or how
        tail = " · ^O to watch" if how == "started" else ""
        self.event_queue.put(ChatNote(session_key(project, link["parent"]), f"{present(name, doing)} · {how}{tail}"))

    def _note_lost(self, project: Path, chat_id: str, link: dict) -> None:
        """A child marked running that nothing runs, twice in a row, was lost with its process."""
        from rat import children, subchat

        skey = session_key(project, chat_id)
        if self.is_running(skey) or self.sessions.has_queued(skey):
            self._missing_children.discard(skey)
        elif skey not in self._missing_children:
            self._missing_children.add(skey)
        else:
            self._missing_children.discard(skey)
            link.update(status="failed", card=subchat.result_card(chat_id, children.name_of(link["task"])[:60],
                                                                  "stopped without a result", False))

    def deliver_agent_mail(self, only: Path | None = None) -> None:
        """Deliver queued messages whose recipient is idle."""
        from rat.agents import deliver_mail

        store = self.engine.store
        if only is not None:
            folders = [only]
        else:
            from rat.board import known_projects

            folders = [p for p in known_projects(store.load_state()) if p.is_dir()]
        seen: set[str] = set()
        for project in folders:
            if not project or not Path(project).is_dir():
                continue
            key = str(Path(project).resolve())
            if key in seen:
                continue
            seen.add(key)

            def submit(proj, chat_id, prompt, _self=self):
                skey = session_key(proj, chat_id)
                if _self.is_running(skey) or _self.sessions.has_queued(skey):
                    raise RuntimeError("busy")
                _self.submit(proj, chat_id, prompt)

            try:
                deliver_mail(store, Path(project), submit)
            except Exception:
                warn("runtime: agent mail of %s not delivered", Path(project).name)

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
                    self.run_children()
                    self.deliver_agent_mail()
                    self.start_waiting_builds()  # a build in another RAT window does not tell this one when it ends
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
            return bool(run is not None and run.live_steer and run.thread is not None and run.thread.is_alive())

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
        self.start_job_delivery()  # a turn may start `rat job run`: its result comes back while this process runs

        # Auto mode is resolved for real in _start_turn; resolve it here too, to know whether this turn edits.
        eff_mode = resolve_mode(prompt, cfg.mode) if cfg.mode == AUTO else cfg.mode
        with self._lock:
            busy = self._draining or skey in self._runs  # draining for sleep, or a /bg on a busy chat: queue it
            wait = not busy and eff_mode == "build" and not use_worktree and self._repo_builder(proj, skey) is not None
            if busy or wait:
                qmsg = self.sessions.enqueue(proj, chat_id, prompt, config=cfg, use_worktree=use_worktree, split=split,
                                             bypass_diet=bypass_diet, bypass_budget=bypass_budget)
                if wait:
                    self._waiting.add(qmsg.id)
                return "queued", qmsg, []
            # Hold the slot now: the prep below is slow, and a second submit on this chat must queue behind us.
            reserved = self._reserve(skey, proj, chat_id, cfg, eff_mode, use_worktree)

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

    def _reserve(self, skey: str, proj: Path, chat_id: str, cfg: SessionConfig, mode: str,
                 use_worktree: bool = False) -> _ActiveRun:
        """Placeholder run that marks the chat busy until _start_turn replaces it. Caller holds self._lock."""
        run = _ActiveRun(session_key=skey, project_dir=proj, chat_id=chat_id, title=chat_id[:8],
                         agent=cfg.agent or "", mode=mode, cancel_event=threading.Event(), reserved=True,
                         use_worktree=use_worktree)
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
                and run.live_steer
                and run.steer_path is not None
                and run.thread is not None
                and run.thread.is_alive()
                and not run.cancel_event.is_set()
            ):
                from rat.turn_spec import send_steer

                send_steer(run.steer_path, prompt)
                run.last_activity_at = time.monotonic()
                run.preview = f"steer: {prompt.strip().splitlines()[0][:48]}"
                return "steered_live"
            had_active = run is not None
            if run is not None:
                run.steered = True

        if had_active:
            self.cancel_session(skey, join_timeout=2.0)
            self._release(skey, run)

        try:
            self.submit(proj, chat_id, prompt, config=cfg, bypass_diet=bypass_diet)
        finally:
            if had_active:  # the new turn may only read, or have failed to start: then the repo is free
                self.start_waiting_builds()
        return "stop_and_steer" if had_active else "started"

    # ── One build at a time in a repo ───────────────────────────────────────

    def _repo_builder(self, proj: Path, skey: str) -> tuple[Path, str] | None:
        """The (project, chat) whose turn is editing `proj`'s repo now, in this window or another. Caller holds the lock."""
        repo = _repo_of(proj)
        for k, r in self._runs.items():
            if k != skey and r.mode == "build" and not r.use_worktree and _repo_of(r.project_dir) == repo:
                return r.project_dir, r.chat_id
        from rat.turn_spec import live_turns

        def _edits_here(spec) -> bool:  # this window's own turns are in _runs
            other = Path(spec.project_dir)
            return (spec.owner_pid != os.getpid() and not spec.use_worktree and spec.config.get("mode") == "build"
                    and session_key(other, spec.chat_id) != skey and _repo_of(other) == repo)

        other = next(live_turns(self.turns_dir, _edits_here), None)
        return (Path(other.project_dir), other.chat_id) if other else None

    def waiting_for(self, project_dir: Path, chat_id: str) -> str:
        """The title of the chat this one's next build waits for, "" when it does not wait."""
        proj = project_dir.resolve()
        with self._lock:
            if not any(q.id in self._waiting for q in self.sessions.list_queue(proj, chat_id)):
                return ""
            other = self._repo_builder(proj, session_key(proj, chat_id))
        return (self.engine.store.get_chat_title(*other) or other[1][:8]) if other else ""

    def start_waiting_builds(self) -> int:
        """Start the queued builds whose repo is free, the oldest first. Returns how many started."""
        with self._lock:
            if not self._waiting:
                return 0
            queued = self.sessions.all_queued()
            self._waiting &= {q.id for q in queued}  # /queue rm
            ready = [q for q in queued if q.id in self._waiting]
        started = 0
        for q in ready:
            try:
                started += self._start_queued(q)
            except Exception:
                warn("runtime: queued message %s did not start", q.id)
        return started

    def drain_next_queued(self, project_dir: Path, chat_id: str) -> bool:
        """Start the chat's next queued message (/queue run); a build still waits while its repo is busy."""
        q = self.sessions.list_queue(project_dir, chat_id)
        return bool(q) and self._start_queued(q[0])

    def _start_queued(self, qmsg: QueuedMessage) -> bool:
        proj = Path(qmsg.project)
        skey = session_key(proj, qmsg.chat_id)
        cfg = SessionConfig(agent=qmsg.agent, model=qmsg.model, mode=qmsg.mode, effort=qmsg.effort)
        mode = resolve_mode(qmsg.prompt, cfg.mode) if cfg.mode == AUTO else cfg.mode
        with self._lock:
            if self._draining or skey in self._runs:
                return False
            if mode == "build" and not qmsg.use_worktree and self._repo_builder(proj, skey) is not None:
                self._waiting.add(qmsg.id)
                return False
            self._waiting.discard(qmsg.id)
            if self.sessions.pop_queued(qmsg.id) is None:
                return False  # removed meanwhile
            reserved = self._reserve(skey, proj, qmsg.chat_id, cfg, mode, qmsg.use_worktree)
        try:
            expanded, _ = expand_file_attachments(qmsg.prompt, proj)
            self._start_turn(proj, qmsg.chat_id, qmsg.prompt, expanded, cfg, use_worktree=qmsg.use_worktree,
                             from_queue=True, split=qmsg.split, bypass_diet=qmsg.bypass_diet,
                             bypass_budget=qmsg.bypass_budget)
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
        """Start the turn where it runs (a host process, or a thread when `hosts` is off) and tail its event file."""
        from rat import children
        from rat.turn_events import EventReader
        from rat.turn_spec import TurnSpec

        skey = session_key(project_dir, chat_id)
        children.new_request(self.engine.store, project_dir, chat_id, raw_prompt)
        if cfg.mode == AUTO:  # resolved here too, so the run's mode is right before its first event (it decides who waits)
            cfg = replace(cfg, mode=resolve_mode(expanded_prompt, cfg.mode))
        base = self.turns_dir / f"{project_slug(project_dir)}-{chat_id}-{uuid.uuid4().hex[:8]}"
        spec = TurnSpec(
            project_dir=str(project_dir), chat_id=chat_id, prompt=raw_prompt, expanded_prompt=expanded_prompt,
            config=asdict(cfg), use_worktree=use_worktree, split=list(split) if split else None,
            bypass_diet=bypass_diet, bypass_budget=bypass_budget, from_queue=from_queue,
            events_path=f"{base}.jsonl", steer_path=f"{base}.steer", pid_path=f"{base}.pid", owner_pid=os.getpid(),
        )
        with self._lock:
            prev = self._runs.get(skey)
        # A cancel that arrived while the slot was only reserved must reach the real run.
        cancel_ev = prev.cancel_event if prev is not None and prev.reserved else threading.Event()
        run = _ActiveRun(session_key=skey, project_dir=project_dir, chat_id=chat_id, title=chat_id[:8],
                         agent=cfg.agent or "", mode=cfg.mode, cancel_event=cancel_ev, steer_path=Path(spec.steer_path),
                         use_worktree=use_worktree)
        self.turns_dir.mkdir(parents=True, exist_ok=True)
        Path(spec.events_path).touch()
        with self._lock:
            self._last_errors.pop(skey, None)
            self._runs[skey] = run
        if self.hosts:
            from rat.turn_spec import start_host

            run.host_pid = start_host(spec)
        else:
            self._run_here(spec, cancel_ev)
        t = threading.Thread(target=self._tail, args=(run, EventReader(Path(spec.events_path)), spec),
                             name=f"rat-turn-{chat_id[:8]}", daemon=True)
        run.thread = t
        t.start()

    def _run_here(self, spec, cancel: threading.Event) -> None:
        """Run the turn on a thread of this process, writing the same event file a host writes. For callers that
        stand in for the agent inside this process (tests); the shell uses hosts."""
        from rat.turn_events import EventWriter
        from rat.turn_spec import _tail_steer

        steer: queue.Queue[str] = queue.Queue()
        done = threading.Event()
        threading.Thread(target=_tail_steer, args=(Path(spec.steer_path), steer, done), daemon=True).start()
        writer = EventWriter(Path(spec.events_path))

        def _work() -> None:
            try:
                run_turn(spec, writer.emit, cancel, steer, engine=self.engine, sessions=self.sessions,
                         application=self.application)
            finally:
                done.set()
                writer.close()

        skey = session_key(Path(spec.project_dir), spec.chat_id)
        threading.Thread(target=lifeline.run_owned(skey, _work), daemon=True).start()

    TAIL_POLL_S = 0.05

    def _tail(self, run: _ActiveRun, reader, spec, *, catch_up: bool = False) -> None:
        """Feed the turn's events to the dock and the UI until TurnFinished; then settle the chat. A host that ends
        without writing TurnFinished (killed, crashed) is reported as a failed turn.

        `catch_up`: the turn was adopted, so the events already written were shown (or not) by an earlier shell. They
        update the dock only; if they held reply text, the rest of it is held too and the reply is shown whole at the
        end, so the screen gets neither a gap nor a repeat."""
        fin: TurnFinishedEvent | None = None
        hold_text, first = False, True
        while fin is None:
            evs = reader.read_new()
            for ev in evs:
                if isinstance(ev, TurnFinishedEvent):
                    fin = ev
                    break
                old = catch_up and first
                hold_text = hold_text or (old and isinstance(ev, ParagraphEvent))
                self._apply(run, ev, forward=not old and not (hold_text and isinstance(ev, ParagraphEvent)))
            first = False
            if fin is not None or evs:
                continue
            if run.host_gone or (run.host_pid and not _pid_alive(run.host_pid)):
                fin = next((e for e in reader.read_new() if isinstance(e, TurnFinishedEvent)), None) or TurnFinishedEvent(
                    session_key=run.session_key, project_dir=run.project_dir, chat_id=run.chat_id, title=run.title,
                    outcome=None, cancelled=run.cancel_event.is_set(), error=HOST_GONE, had_streamed_output=False)
                break
            time.sleep(self.TAIL_POLL_S)
        if hold_text and fin.had_streamed_output:
            fin = replace(fin, had_streamed_output=False)  # print the whole reply now
        self._settle(run, fin, spec)

    def adopt(self) -> int:
        """Take over the turns an earlier RAT left here (a /reload, a crash): show them as working and report each
        once it ends; one that ended meanwhile is reported now. A turn another open RAT window started stays with
        that window. Returns how many turns were taken over."""
        from rat.jsonio import file_lock
        from rat.turn_events import EventReader
        from rat.turn_spec import TurnSpec, host_of

        if not self.turns_dir.is_dir():
            return 0
        me, taken = os.getpid(), 0
        with self._lock:
            tailed = {str(r.steer_path) for r in self._runs.values() if r.steer_path is not None}
        for sp in sorted(self.turns_dir.glob("*.spec.json")):
            try:
                with file_lock(sp, lock_file=self.turns_dir.parent / "turns.lock"):
                    spec = TurnSpec.load(sp)
                    if spec.steer_path in tailed:
                        continue  # this shell tails it already
                    owner = spec.owner_pid
                    if owner and owner != me and _pid_alive(owner):
                        continue  # another open RAT window's turn
                    spec.owner_pid = me  # claimed: no other shell reports it too
                    spec.save(sp)
            except (OSError, ValueError, TypeError):
                continue
            pid, age = host_of(spec.pid_path)
            proj = Path(spec.project_dir)
            skey = session_key(proj, spec.chat_id)
            run = _ActiveRun(session_key=skey, project_dir=proj, chat_id=spec.chat_id, title=spec.chat_id[:8],
                             agent=str(spec.config.get("agent") or ""), mode=str(spec.config.get("mode") or ""),
                             cancel_event=threading.Event(), steer_path=Path(spec.steer_path),
                             host_pid=pid, host_gone=not pid, use_worktree=spec.use_worktree,
                             started_at=time.monotonic() - age)  # the dock's timer goes on from the turn's start
            with self._lock:
                if skey in self._runs:
                    continue
                self._runs[skey] = run
            t = threading.Thread(target=self._tail, args=(run, EventReader(Path(spec.events_path)), spec),
                                 kwargs={"catch_up": True}, name=f"rat-turn-{spec.chat_id[:8]}", daemon=True)
            run.thread = t
            t.start()
            taken += 1
        return taken

    def _settle(self, run: _ActiveRun, fin: TurnFinishedEvent, spec) -> None:
        skey = run.session_key
        with self._lock:
            if self._runs.get(skey) is run:
                del self._runs[skey]
            if fin.error:
                self._last_errors[skey] = fin.error[:80]
        for p in (spec.events_path, spec.steer_path, spec.pid_path, str(spec_path_for(spec))):
            if p:
                Path(p).unlink(missing_ok=True)
        err = Path(spec.events_path).with_suffix(".err")
        if err.is_file() and err.stat().st_size == 0:
            err.unlink(missing_ok=True)
        self.event_queue.put(fin)
        # Auto-drain next queued message ONLY on clean completion. A /bg turn counts too: its edits wait
        # in their own worktree, and a message queued behind it otherwise never started.
        if not fin.cancelled and fin.error is None and fin.outcome is not None and fin.outcome.result.exit_code == 0:
            with self._lock:
                self._waiting |= {q.id for q in self.sessions.list_queue(run.project_dir, run.chat_id)[:1]}
        if not run.steered:
            self.start_waiting_builds()

    def _apply(self, run: _ActiveRun, ev: RuntimeEvent, *, forward: bool = True) -> None:
        """Keep `run` (what the dock shows) current from one event of its turn; pass the rest to the UI unless
        `forward` is off."""
        with self._lock:
            run.last_activity_at = time.monotonic()
            if isinstance(ev, TurnStartedEvent):
                run.title, run.agent, run.mode, run.live_steer = ev.title, ev.agent, ev.mode, ev.live_steer
            elif isinstance(ev, RouteEvent):
                run.agent = ev.agent
            elif isinstance(ev, ToolEvent):
                run.tokens, run.tokens_exact, run.step = ev.tokens, ev.exact, ev.step
                run.preview = f"{ev.verb} {ev.detail}".strip() or ev.verb
            elif isinstance(ev, ProgressEvent):
                run.tokens, run.tokens_exact, run.step = ev.tokens, ev.exact, ev.step
                run.preview = ev.preview or run.preview
                run.focus = ev.focus or run.focus
                run.node = ev.node or run.node
                return
            elif isinstance(ev, StepEvent):
                for i, existing in enumerate(run.steps):
                    if existing.step_id == ev.record.step_id:
                        run.steps[i] = ev.record
                        break
                else:
                    run.steps.append(ev.record)
                return
            elif isinstance(ev, TurnFinishedEvent):
                return  # the caller settles the run, then hands this to the UI
        if forward:
            self.event_queue.put(ev)


    def cancel_session(self, skey: str, join_timeout: float = 1.5) -> bool:
        with self._lock:
            run = self._runs.get(skey)
            if run is None:
                return False
            run.cancel_event.set()
            t, pid = run.thread, run.host_pid
        if pid:
            _signal_host(pid)  # the host cancels the turn like ^C and still writes TurnFinished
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
            self._draining = True  # RAT is closing: a build that waited for one of these stays in the queue
            runs = list(self._runs.values())
        for r in runs:
            r.cancel_event.set()
            if r.host_pid:
                _signal_host(r.host_pid)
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


PROGRESS_EVERY_S = 0.3  # a live preview line at most this often: in a host each event is a line in a file


def run_turn(
    spec: "TurnSpec",
    emit: Callable[[RuntimeEvent], None],
    cancel: threading.Event,
    steer: queue.Queue[str] | None,
    *,
    engine: WakeupEngine,
    sessions: SessionManager,
    application: RatApplication | None = None,
) -> TurnFinishedEvent:
    """One chat turn, start to end, told as events: TurnStarted (unless no agent could be chosen), the live ones,
    and TurnFinished, which is also returned. The shell runs this on a thread; a turn host runs it in its own
    process with `emit` writing the event file."""
    project_dir = Path(spec.project_dir)
    chat_id = spec.chat_id
    skey = session_key(project_dir, chat_id)
    cfg = SessionConfig(**spec.config)
    split = (spec.split[0], spec.split[1]) if spec.split else None
    expanded_prompt = spec.expanded_prompt or spec.prompt
    if cfg.mode == AUTO:  # resolve once so every layer below sees a concrete mode
        cfg = replace(cfg, mode=resolve_mode(expanded_prompt, cfg.mode))
    store = engine.store
    recent_t = store.load_turns(project_dir, chat_id=chat_id, limit=5)
    has_cloud_t = any(t.agent not in ("ollama", "handoff") for t in recent_t)
    title = store.get_chat_title(project_dir, chat_id, turns=recent_t) or chat_id[:8]

    def _finished(outcome: TurnOutcome | None, cancelled: bool, err: str | None, streamed: bool,
                  rule: dict | None = None) -> TurnFinishedEvent:
        fin = TurnFinishedEvent(session_key=skey, project_dir=project_dir, chat_id=chat_id, title=title,
                                outcome=outcome, cancelled=cancelled, error=err, had_streamed_output=streamed,
                                proposed_rule=rule)
        emit(fin)
        return fin

    try:
        dec = engine.choose_agent(prompt=expanded_prompt, preferred=cfg.agent, allow_local_triage=not has_cloud_t)
    except (RuntimeError, ValueError) as exc:
        # No agent CLI, or a pinned lane that is gone: a turn error the UI shows, not a crash of the shell.
        return _finished(None, False, describe_error(exc), False)
    live_steer = (
        steer is not None
        and dec.agent in ("claude", "claude_code")
        and os.environ.get("RAT_CLAUDE_STREAM_INPUT", "1") != "0"
    )
    emit(TurnStartedEvent(session_key=skey, project_dir=project_dir, chat_id=chat_id, title=title,
                          prompt=spec.prompt, agent=dec.agent, mode=cfg.mode, from_queue=spec.from_queue,
                          live_steer=live_steer))

    pbuf = ParagraphBuffer()
    had_streamed = False
    outcome: TurnOutcome | None = None
    err_msg: str | None = None
    live = {"tokens": 0, "exact": False, "step": 0, "at": 0.0}

    def _progress(tokens: int, exact: bool, step: int, preview: str = "", focus: str = "", force: bool = False) -> None:
        now = time.monotonic()
        moved = (tokens, exact, step) != (live["tokens"], live["exact"], live["step"])
        if not (force or focus or now - live["at"] >= PROGRESS_EVERY_S or (moved and not preview)):
            return
        live.update(tokens=tokens, exact=exact, step=step, at=now)
        emit(ProgressEvent(skey, tokens, exact, step, preview=preview, focus=focus))

    def _on_tool(step_i: int, verb: str, detail: str, tok_n: int, exact: bool, el: float,
                 ins: int = 0, dels: int = 0) -> None:
        nonlocal had_streamed
        if cancel.is_set():
            return
        verb = normalize_tool_verb(verb)
        flushed = pbuf.flush()
        if flushed:
            had_streamed = True
            emit(ParagraphEvent(skey, flushed))
        live.update(tokens=tok_n, exact=exact, step=step_i)
        emit(ToolEvent(skey, step_i, verb, detail, tok_n, exact, el, ins=ins, dels=dels))

    def _on_delta(chunk: str) -> None:
        nonlocal had_streamed
        if cancel.is_set() or not chunk:
            return
        completed = pbuf.feed(chunk)
        prev = pbuf.preview_line()
        if prev:
            _progress(int(live["tokens"]), bool(live["exact"]), int(live["step"]), preview=prev)
        for para in completed:
            had_streamed = True
            emit(ParagraphEvent(skey, para))

    def _on_step(step_id: int, verb: str, h_sum: str, r_det: str, st_state: str, tok_n: int, exact: bool,
                 el: float) -> None:
        if cancel.is_set():
            return
        if verb == "focus":
            if h_sum:
                _progress(tok_n, exact, step_id, focus=h_sum)
            return
        _progress(tok_n, exact, step_id, force=True)
        if verb:
            status: Literal["running", "done"] = "done" if st_state == "DONE" else "running"
            emit(StepEvent(skey, StepRecord(step_id, normalize_tool_verb(verb), h_sum, r_det, status, el)))

    def _on_application_event(event) -> None:
        nonlocal had_streamed
        data = event.data
        if event.type == "delta":
            _on_delta(str(data.get("text") or ""))
        elif event.type == "progress":
            _progress(int(data.get("tokens") or 0), bool(data.get("exact")), int(data.get("step") or 0))
        elif event.type == "tool":
            _on_tool(int(data.get("step") or 0), str(data.get("verb") or ""),
                     str(data.get("detail") or ""), int(data.get("tokens") or 0),
                     bool(data.get("exact")), float(data.get("elapsed") or 0),
                     ins=int(data.get("ins") or 0), dels=int(data.get("dels") or 0))
        elif event.type == "switch" and not cancel.is_set():
            emit(SwitchEvent(skey, str(data.get("old") or ""), str(data.get("new") or ""),
                             data.get("model"), str(data.get("reason") or "")))
        elif event.type == "route" and not cancel.is_set():
            r_agent = str(data.get("agent") or "")
            if r_agent:
                emit(RouteEvent(skey, r_agent, str(data.get("model") or "")))
        elif event.type == "node":
            emit(ProgressEvent(skey, int(live["tokens"]), bool(live["exact"]), int(live["step"]),
                               node=str(data.get("node") or "")))
        elif event.type == "auto_continue" and not cancel.is_set():
            flushed = pbuf.flush()
            if flushed:
                had_streamed = True
                emit(ParagraphEvent(skey, flushed))
            emit(AutoContinueEvent(skey, int(data.get("round") or 1), int(data.get("limit") or 1),
                                   str(data.get("why") or "hit turn cap")))
        elif event.type == "step":
            _on_step(int(data.get("step_id") or 0), str(data.get("verb") or ""),
                     str(data.get("summary") or ""), str(data.get("detail") or ""),
                     str(data.get("status") or ""), int(data.get("tokens") or 0),
                     bool(data.get("exact")), float(data.get("elapsed") or 0))

    try:
        response = (application or RatApplication(engine)).execute(
            ExecutionRequest(
                operation="chat_turn", prompt=expanded_prompt, workdir=project_dir,
                chat_id=chat_id, state=sessions.state, pinned_agent=cfg.agent,
                model=cfg.model, effort=cfg.effort, mode=cfg.mode,
                bypass_diet=spec.bypass_diet, bypass_budget=spec.bypass_budget, use_worktree=spec.use_worktree,
                cancel_event=cancel, steer_queue=steer if live_steer else None, split=split,
            ),
            on_event=_on_application_event,
        )
        outcome = response.native_result
        if outcome.worktree_path is not None and outcome.result.diff.strip():
            sessions.set_last_worktree(
                project_dir, chat_id, outcome.worktree_path, outcome.worktree_branch or "", outcome.result.diff
            )
    except Exception as exc:
        err_msg = describe_error(exc)
        warn("runtime: turn %s failed", skey)
    tail = pbuf.flush()
    if tail and not cancel.is_set():
        had_streamed = True
        emit(ParagraphEvent(skey, tail))
    cancelled = cancel.is_set()
    try:  # a failure here must not keep TurnFinishedEvent from the UI
        deliver_subchat_result(store, project_dir, chat_id, title, outcome, err_msg, cancelled=cancelled)
    except Exception:
        warn("runtime: subchat result for %s not delivered", skey)
    rule = None
    if outcome is not None and not cancelled and err_msg is None:
        rule = _rule_to_offer(engine, sessions, spec, recent_t, outcome, cancel)
    return _finished(outcome, cancelled, err_msg, had_streamed, rule)


def _rule_to_offer(engine: WakeupEngine, sessions: SessionManager, spec: "TurnSpec", turns_before: list,
                   outcome: TurnOutcome, cancel: threading.Event) -> dict | None:
    """The project rule this turn's prompt stands for, when it corrected one of the last two turns."""
    from rat.rules import is_correction_prompt

    if spec.from_queue or not is_correction_prompt(spec.prompt):
        return None
    from rat.rule_maker import rule_from_turn
    from rat.token_diet import is_diet_bypassed

    before = next((t.change for t in reversed(turns_before[-2:]) if t.change.strip()), "")
    if not before or is_diet_bypassed(sessions.state, bypass_turn=spec.bypass_diet):
        return None
    try:
        rule = rule_from_turn(engine, Path(spec.project_dir), spec.prompt, before, outcome, cancel)
    except Exception:  # an offer is a bonus: it must never fail the turn
        warn("runtime: no rule from the correction in %s", spec.chat_id)
        return None
    return asdict(rule) if rule is not None else None


def deliver_subchat_result(
    store,
    project_dir: Path,
    chat_id: str,
    title: str,
    outcome: TurnOutcome | None,
    err_msg: str | None,
    cancelled: bool = False,
) -> None:
    """When a subchat's turn ends, add its short result card to the parent as a turn. The result of a chat that an agent
    opened waits for its siblings instead, and wakes the parent with them (rat.children).

    A cancelled subchat gets a card too, or the parent waits for a result that never comes."""
    from rat import children, subchat
    from rat.store import SessionTurn

    parent_id = subchat.parent_of(store, project_dir, chat_id)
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
    if outcome is not None and getattr(outcome.result, "stopped_reason", "") == "loop_guard":
        ok, head = False, "stopped by rat: a tool call repeated"
    if cancelled:
        card = subchat.result_card(chat_id, title, "cancelled before it finished", False, head="cancelled")
    else:
        body = text or (err_msg or "")
        card = subchat.result_card(chat_id, title, f"{why}\n\n{body}" if why else body, ok, head=head)
    if outcome is not None and not cancelled:
        note = children.land_worker(store, project_dir, chat_id, getattr(outcome.result, "diff", "") or "")
        if note:
            card = f"{card}\n{note}"
    if children.turn_ended(store, project_dir, chat_id, ok=ok, cancelled=cancelled, card=card, text=text) or not parent_id:
        return
    task = subchat.load_links(store, project_dir).get(chat_id, {}).get("task", "")
    store.append_turn(
        project_dir,
        SessionTurn.make(subchat.SUBCHAT_AGENT, f"/sub {task}".strip(), card, "ok" if ok else "failed"),
        chat_id=parent_id,
    )
    subchat.set_status(store, project_dir, chat_id, "cancelled" if cancelled else ("done" if ok else "failed"))
