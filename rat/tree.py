"""/tree: try the goal directly, and only when that fails its check, plan once and run the plan's leaves.

    goal -> direct attempt -> root check passes -> done
                           -> no check command  -> unverified (never "passed")
                           -> check fails       -> one planner call returns the whole tree (JSON schema, one
                                                   repair call) -> leaves run, independent ones at the same
                                                   time, each in its own git worktree and with its
                                                   own check -> a failed leaf is replanned once, alone
                                                -> steps that still failed: ask once whether to try them again
                                                -> the root check runs on the original goal: only it makes the
                                                   tree "done"; when it fails, up to two repair calls, each
                                                   followed by the check again
    a passed check is run once more on the starting code with only the changed tests (`rat.proof`): when it passes there
    too, no test covers the change and the tree is "unverified"

Every tree has a dollar and a token cap, checked before each model call. A lane whose quota is under the floor
(`quota_floor_pct`, 15% by default) gives way to the first healthy cloud lane of the default order, never to the local
model; with none, or when the lane was named, the call is refused. With an `ask` hook (the shell) the tree then waits for the user:
the node shows "needs you" until they raise the cap or run past the floor; without one (`rat tree`, `rat eval`) a cap
stops the tree and the floor pauses it, both resumable. The tree is saved after every change, and
every change is appended to the tree's event log, so `rat tree resume <id>` continues without rerunning a finished
leaf. A leaf is handed its goal, its files, a diff summary of the leaves it depends on and the exact error lines of
its last failure: never a transcript.

The model calls and the checks are injected (`Hooks`), so the flow is testable without an agent CLI;
`engine_hooks` wires them to a `WakeupEngine`.
"""
from __future__ import annotations

import contextvars
import json
import queue
import re
import shutil
import threading
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager, nullcontext
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import TYPE_CHECKING, Callable, NoReturn

from rat import envfile, leaf_space
from rat.graph import (  # noqa: F401  (the plan model; callers still import it from here)
    LEAF_SCHEMA, MAX_CHILDREN, MAX_LEAVES, PLAN_SCHEMA, Node, NodeStatus, _expand, _graph_errors, _json_objects,
    _leaf_deps, _node, _order, _schema_errors, files_outside, leaf_errors, may_overlap, parse_plan, python_caches,
    ready_leaves, serialize_writers,
)
from rat.jsonio import atomic_write_json
from rat.lanes import HAIKU, canonical
from rat.leaf_space import LeafSpace
from rat.log import warn
from rat.ptr import settings as ptr_settings
from rat.ptr.treelink import link_for
from rat.quota_screen import quota_floor_reason

if TYPE_CHECKING:
    from rat.tree_chats import StepChats

try:
    import fcntl
except ImportError:  # Windows: no lock
    fcntl = None  # type: ignore[assignment]

TreeStatus = str  # running | needs_you | done | failed | unverified | stopped | paused | cancelled

DEFAULT_MAX_USD = 2.0
DEFAULT_MAX_TOKENS = 4_000_000
UNPRICED_CALL_USD = 0.50  # a call whose dollars nobody reported is charged this, never $0
UNMETERED_CALL_TOKENS = 200_000  # likewise for a call that reported no token count
WARN_AT = (70, 85)
MAX_REPLANS_PER_LEAF = 1
MAX_FIX_ROUNDS = 2  # repairs of a failed project check, per run
DEFAULT_PARALLEL = 3
MAX_PARALLEL = 8
SIGNAL_GRACE = 0.3  # seconds between a Ctrl-C reaching a git command and reaching us
STOP_POLL = 0.25  # seconds between looks for a stop request from another process (stop_file)
PROOF_ENDS = {  # what the proof found -> how the tree ends, and what its reason adds
    "proven": ("done", "a test fails without this change"),
    "not_proven": ("unverified", "no test fails without this change"),
    "tests_only": ("done", ""),
    "no_change": ("unverified", "nothing changed"),
    "unknown": ("done", "could not be tested on the old code"),
}
ENDED = ("done", "failed", "skipped")  # a step in one of these does not run again in this run


# ── budget ───────────────────────────────────────────────────────────────────

@dataclass
class TreeBudget:
    """Dollar and token cap for one tree. Thread-safe; a call with unknown usage is charged a pessimistic
    stand-in (`UNPRICED_CALL_USD`, `UNMETERED_CALL_TOKENS`), never zero."""
    max_usd: float = DEFAULT_MAX_USD
    max_tokens: int = DEFAULT_MAX_TOKENS
    spent_usd: float = 0.0
    spent_tokens: int = 0
    calls: int = 0
    unpriced_calls: int = 0
    unmetered_calls: int = 0
    warned: list[int] = field(default_factory=list)

    def __post_init__(self) -> None:
        self._lock = threading.Lock()

    def stop_reason(self) -> str | None:
        with self._lock:
            if self.spent_usd >= self.max_usd:
                return f"dollar cap reached (${self.spent_usd:.2f} of ${self.max_usd:.2f})"
            if self.spent_tokens >= self.max_tokens:
                return f"token cap reached ({self.spent_tokens:,} of {self.max_tokens:,})"
            return None

    def charge(self, cost_usd: float | None, tokens: int | None) -> list[int]:
        """Record one call; returns the warning levels (70, 85) this call crossed for the first time."""
        with self._lock:
            self.calls += 1
            if cost_usd is None:
                self.unpriced_calls += 1
                cost_usd = UNPRICED_CALL_USD
            if tokens is None:
                self.unmetered_calls += 1
                tokens = UNMETERED_CALL_TOKENS
            self.spent_usd = round(self.spent_usd + max(0.0, float(cost_usd)), 6)
            self.spent_tokens += max(0, int(tokens))
            pct = max(self.spent_usd / self.max_usd if self.max_usd > 0 else 1.0,
                      self.spent_tokens / self.max_tokens if self.max_tokens > 0 else 1.0) * 100
            crossed = [w for w in WARN_AT if pct >= w and w not in self.warned]
            self.warned.extend(crossed)
            return crossed

    def raise_cap(self) -> str:
        """Double whichever cap was reached (the user approved going on); returns the new caps, one line."""
        with self._lock:
            if self.spent_usd >= self.max_usd:
                self.max_usd = round(self.max_usd * 2, 2)
            if self.spent_tokens >= self.max_tokens:
                self.max_tokens *= 2
            self.warned = [w for w in self.warned if self._pct() >= w]
            return f"${self.max_usd:.2f}, {self.max_tokens:,} tokens"

    def _pct(self) -> float:
        return max(self.spent_usd / self.max_usd if self.max_usd > 0 else 1.0,
                   self.spent_tokens / self.max_tokens if self.max_tokens > 0 else 1.0) * 100

    def to_dict(self) -> dict:
        with self._lock:
            return {k: v for k, v in asdict(self).items()}

    @classmethod
    def from_dict(cls, d: dict) -> "TreeBudget":
        known = {k: d[k] for k in cls.__dataclass_fields__ if k in d}
        return cls(**known)


# ── the tree and its files ───────────────────────────────────────────────────

@dataclass
class Tree:
    id: str
    goal: str
    workdir: str
    root_check: str = ""  # the project check; "" means the result can only be unverified
    force_split: bool = False
    fork: bool = False  # experiment: the planner's call is a saved Claude session and every leaf starts from a fork of it
    explore_session: str = ""  # that saved session's id, once the planner has run
    parallel: int = DEFAULT_PARALLEL  # steps that may run at the same time
    start_tree: str = ""  # snapshot of the folder before the direct attempt; "" when there is none to compare with
    proof: str = ""  # what the proof found, a key of PROOF_ENDS; "" when it did not run
    chat_id: str = ""  # the chat /tree was typed in: the tree and its steps are chats under it (rat.tree_chats)
    status: TreeStatus = "running"
    phase: str = "direct"  # direct | plan | leaves | root_check | end
    reason: str = ""  # why it ended the way it did, one line
    plan_why: str = ""
    root: Node = field(default_factory=lambda: Node(id="root", goal=""))
    nodes: list[Node] = field(default_factory=list)
    budget: TreeBudget = field(default_factory=TreeBudget)
    created: float = field(default_factory=time.time)
    updated: float = 0.0
    seq: int = 0  # events written so far

    def to_dict(self) -> dict:
        d = {k: getattr(self, k) for k in ("id", "goal", "workdir", "root_check", "force_split", "fork",
                                            "explore_session", "parallel", "start_tree", "proof", "chat_id", "status",
                                            "phase", "reason", "plan_why", "created", "updated", "seq")}
        d["root"] = asdict(self.root)
        d["nodes"] = [asdict(n) for n in self.nodes]
        d["budget"] = self.budget.to_dict()
        return d

    @classmethod
    def from_dict(cls, d: dict) -> "Tree":
        fields = Node.__dataclass_fields__
        mk = lambda x: Node(**{k: v for k, v in x.items() if k in fields})  # noqa: E731
        t = cls(id=d["id"], goal=d["goal"], workdir=d["workdir"])
        for k in ("root_check", "force_split", "fork", "explore_session", "parallel", "start_tree", "proof", "chat_id",
                  "status", "phase", "reason", "plan_why", "created", "updated", "seq"):
            if k in d:
                setattr(t, k, d[k])
        t.root = mk(d["root"])
        t.nodes = [mk(x) for x in d.get("nodes", [])]
        t.budget = TreeBudget.from_dict(d.get("budget", {}))
        return t

    def leaves(self) -> list[Node]:
        """The planned steps: no groups, no repairs."""
        return [n for n in self.nodes if not n.group and not n.repair]


def trees_dir(state_dir: Path) -> Path:
    return Path(state_dir) / "trees"


def tree_file(state_dir: Path, tree_id: str) -> Path:
    return trees_dir(state_dir) / f"{tree_id}.json"


def events_file(state_dir: Path, tree_id: str) -> Path:
    return trees_dir(state_dir) / f"{tree_id}.events.jsonl"


class StillRunning(RuntimeError):
    def __init__(self, tree_id: str) -> None:
        super().__init__(f"tree {tree_id} is still running")


@contextmanager
def running_lock(state_dir: Path, tree_id: str) -> Iterator[None]:
    """Held while a tree runs; `StillRunning` when it is taken. It ends with the process, and no child inherits it."""
    if fcntl is None:
        yield
        return
    trees_dir(state_dir).mkdir(parents=True, exist_ok=True)
    with (trees_dir(state_dir) / f"{tree_id}.lock").open("a") as held:  # Python opens files close-on-exec
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise StillRunning(tree_id) from None
        except OSError:
            warn("tree %s: this file system has no locks", tree_id)
        yield


def stop_file(state_dir: Path, tree_id: str) -> Path:
    """A request to stop a run that another process holds (the Desk's pause/cancel): the run polls for it."""
    return trees_dir(state_dir) / f"{tree_id}.stop"


def request_stop(state_dir: Path, tree_id: str, status: str = "cancelled", detail: str = "") -> None:
    """Ask the live run of this tree to stop with `status` ("paused" or "cancelled"). Written atomically; the run
    removes it when it ends."""
    atomic_write_json(stop_file(state_dir, tree_id), {"status": status, "detail": detail, "ts": time.time()})


def read_stop_request(state_dir: Path, tree_id: str) -> dict | None:
    try:
        req = json.loads(stop_file(state_dir, tree_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(req, dict) or req.get("status") not in ("paused", "cancelled"):
        return None
    return req


def clear_stop_request(state_dir: Path, tree_id: str) -> None:
    try:
        stop_file(state_dir, tree_id).unlink()
    except FileNotFoundError:
        pass


def load_tree(state_dir: Path, tree_id: str) -> Tree:
    fp = tree_file(state_dir, tree_id)
    if not fp.is_file():
        matches = sorted(trees_dir(state_dir).glob(f"{tree_id}*.json"))
        matches = [m for m in matches if not m.name.endswith(".events.jsonl")]
        if len(matches) != 1:
            raise FileNotFoundError(f"no saved tree {tree_id!r}" if not matches else f"tree id {tree_id!r} is ambiguous")
        fp = matches[0]
    return Tree.from_dict(json.loads(fp.read_text(encoding="utf-8")))


def read_events(state_dir: Path, tree_id: str) -> list[dict]:
    fp = events_file(state_dir, tree_id)
    if not fp.is_file():
        return []
    out = []
    for line in fp.read_text(encoding="utf-8").splitlines():
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


# ── injected calls ───────────────────────────────────────────────────────────

@dataclass
class CallResult:
    text: str
    ok: bool  # the agent finished: exit 0, not cancelled, not rejected by a hook
    cost_usd: float | None = None
    tokens: int | None = None
    error: str = ""  # why it was not ok
    cancelled: bool = False
    model: str = ""
    lane: str = ""
    blocked: str = ""  # the call was not made: its lane's quota is under the floor (why, one line)
    session_id: str = ""  # the saved session the call ran in, when it asked for one


@dataclass
class CheckOutcome:
    passed: bool
    exit_code: int
    output: str  # the tail of what the check printed


@dataclass
class Hooks:
    """What the tree needs from the outside world. `call(prompt, role, mode, meta)`: one model call;
    `check(cmd)`: run a shell check in the workdir; `snapshot()`/`diff(a, b)`: git state, for diff summaries;
    `ask(kind, question)`: block until the user approves (True) or declines; None means nobody can be asked;
    `open_space(leaf, finished)`: a worktree of its own for one step, with what git ignores of the `finished` steps'
    files, or None when the folder cannot have any. In a space `call`
    gets it as `meta["workdir"]` and `check` as a second argument. Without spaces steps run one at a time, in the
    folder; `prove(start_tree, cmd)`: whether a test fails without the change, a key of `PROOF_ENDS`."""
    call: Callable[[str, str, str, dict], CallResult]
    check: Callable[..., CheckOutcome]
    snapshot: Callable[[], str | None] = lambda: None
    diff: Callable[[str, str], str] = lambda a, b: ""
    ask: Callable[[str, str], bool] | None = None
    open_space: Callable[[Node, list[str]], LeafSpace | None] | None = None
    prove: Callable[[str, str], str] | None = None


_CALL_SCOPE: contextvars.ContextVar[dict[str, str]] = contextvars.ContextVar("rat_tree_call", default={})


def call_scope() -> dict[str, str]:
    """tree_id, node_id, parent_id and role of the /tree model call being made now; {} outside one."""
    return dict(_CALL_SCOPE.get())


# ── handoffs ─────────────────────────────────────────────────────────────────

_ERR_RE = re.compile(r"(error|Error|ERROR|FAIL|Fail|failed|assert|Traceback|Exception|^E\s|panic|not found)")


def error_lines(text: str, limit: int = 20) -> list[str]:
    """The lines of a check's output that say what failed; the last lines when none match."""
    lines = [ln.rstrip() for ln in (text or "").splitlines() if ln.strip()]
    hits = [ln[:240] for ln in lines if _ERR_RE.search(ln)]
    return (hits[-limit:] if hits else [ln[:240] for ln in lines[-min(limit, 15):]])


def diff_stat(patch: str) -> tuple[list[str], str]:
    """(changed files, "a.py +3 -1, b.py +10 -0") from a unified diff."""
    files: list[str] = []
    counts: dict[str, list[int]] = {}
    cur = ""
    for ln in (patch or "").splitlines():
        if ln.startswith("diff --git "):
            m = re.match(r"diff --git a/(.+?) b/(.+)$", ln)
            cur = m.group(2) if m else ln.split()[-1]
            files.append(cur)
            counts[cur] = [0, 0]
        elif cur and ln.startswith("+") and not ln.startswith("+++"):
            counts[cur][0] += 1
        elif cur and ln.startswith("-") and not ln.startswith("---"):
            counts[cur][1] += 1
    stat = ", ".join(f"{f} +{counts[f][0]} -{counts[f][1]}" for f in files[:12])
    if len(files) > 12:
        stat += f", … {len(files) - 12} more"
    return files, stat


def leaf_prompt(tree: Tree, leaf: Node, space: Path | None = None, brief: str = "") -> str:
    """In a `space`, the project's paths lead there: the agent must not work in the user's folder. A pointer `brief`
    (RAT_PTR=1) is appended, and its report cards of the dependencies stand in for their diff stats."""
    def here(text: str) -> str:
        return text if space is None else envfile.text_in_space(text, Path(tree.workdir), space)

    done = {n.id: n for n in tree.nodes}
    deps = sorted(_leaf_deps(tree.nodes, leaf))
    lines = [
        "You are doing one step of a larger task. Do only this step.",
        f"Overall goal (for orientation): {here(_clip(tree.goal, 600))}",
        f"Your step: {here(leaf.goal)}",
    ]
    if leaf.files:
        lines.append("Files for this step: " + ", ".join(leaf.files))
    dep_lines = [f"- {d}: {here(_clip(done[d].goal, 120))} -> changed {done[d].diff_stat or 'nothing'}"
                 for d in deps if d in done]
    if dep_lines and not brief:
        lines += ["Already done before you:", *dep_lines]
    if leaf.error_lines:
        lines += ["Your last attempt failed with:", *map(here, leaf.error_lines)]
    if leaf.check:
        check = leaf.check if space is None else envfile.command_in_space(leaf.check, Path(tree.workdir), space)
        lines.append(f"Done means this command exits 0: {check}")
    lines.append("Do not use `git stash`: its entries are the user's.")
    if brief:
        lines.append(brief)
    return "\n".join(lines)


def fix_prompt(tree: Tree, exit_code: int, errors: list[str]) -> str:
    return "\n".join([
        "Every step of this task is done, but the project check still fails. Make it pass.",
        f"Task: {tree.goal}",
        f"The check: {tree.root_check}",
        f"It failed (exit {exit_code}) with:",
        *(errors or ["(no output)"]),
        "Fix the cause. Do not weaken, skip or delete tests, and do not change the check.",
    ])


def _not_taken_note(files: list[str]) -> str:
    """Why these files of a step were not merged, and what to do about it."""
    named = ", ".join(_printable(f) for f in files[:5]) + (f" and {len(files) - 5} more" if len(files) > 5 else "")
    # "/": a folder that is a git repository of its own
    why = "git ignores these, or keeps them as another repository" if any(f.endswith("/") for f in files) else \
        "git ignores these"
    # declaring a .env does not help: keys are never merged
    declare = "" if all(map(leaf_space.is_key_file, files)) else "; a step that must deliver one has to declare it"
    return f"{why}, they were not taken over: {named}{declare}"


def _printable(name: str) -> str:
    """A file name git could not decode as UTF-8 holds lone surrogates, which cannot be saved as JSON."""
    return name.encode("utf-8", "replace").decode("utf-8")


def _clip(text: str, n: int) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


PLAN_PROMPT = """{opening}

Task: {goal}
{direct}
Return ONE JSON object and nothing else, matching this JSON schema:
{schema}

Rules:
- 2 to {max_leaves} leaves. Fewer is better. A leaf may have "children" (one level only).
- Each goal is self-contained: the agent doing it sees only its goal, its files, a diff summary of the steps it
  depends on and the error lines of its last failure.
- "files": every file the step may change, tests included, as files or folders, never wildcards. Steps that share
  no file run at the same time. "depends_on": ids of steps that must finish first.
- "check": a shell command that exits 0 when the step is done (a focused test). When there is none, give "no_check"
  with the reason instead.{redo}"""

REPAIR_PROMPT = """Your plan does not match the schema. Problems:
{errors}

Your answer was:
{answer}

Return the corrected JSON object only, matching this schema:
{schema}"""

REPLAN_PROMPT = """One step of a planned task failed. Rewrite only this step, so that it can succeed.

Overall task: {goal}
Failed step: {leaf}
Its check: {check}
It failed with:
{errors}
Finished steps: {finished}

Give "check": a shell command that exits 0 when the step is done (a focused test). When there is none, give "no_check"
with the reason instead.
Return ONE JSON object for the replacement step, with the same id {id!r}, matching this schema:
{schema}
or {{"give_up": true}} if the step cannot be done."""


# ── the run ──────────────────────────────────────────────────────────────────

class TreeRun:
    """Runs (or resumes) one tree to the end. `on_event(event_dict)` sees every event as it is written."""

    def __init__(self, tree: Tree, hooks: Hooks, state_dir: Path, on_event=None,
                 cancel_event: threading.Event | None = None, chats: StepChats | None = None) -> None:
        self.tree = tree
        self.chats = chats
        self._answers: dict[str, tuple[CallResult, str]] = {}  # a step's last answer and change, for its chat
        self._last: dict[str, tuple[CallResult, str, str | None]] = {}  # ... and its check output, for its report
        self._ptr = link_for(tree.id, Path(tree.workdir), events_file(state_dir, tree.id))  # None without RAT_PTR=1
        self.hooks = hooks
        self.state_dir = Path(state_dir)
        self.on_event = on_event or (lambda _e: None)
        self.cancel_event = cancel_event or threading.Event()
        self._lock = threading.RLock()  # the tree's shape and its events; a listener may cause another event
        self._spaces = threading.Lock()  # opening a space and merging one: no step starts from a half-merged folder
        self._questions = threading.RLock()  # one question at a time
        self._stop: _Stop | None = None  # the first reason to end early: no step starts after it
        self._crash: BaseException | None = None  # likewise, for an error that is not a step's own
        self._isolate = False  # steps get a space each
        self._asked_stuck = False  # the user was asked in this run whether to try the failed steps again
        self._stashed: list[tuple[str, str]] = []  # the user's git stash when the steps started
        self._stop_request: dict | None = None  # the Desk's pause/cancel that this run took (stop_file)

    # persistence and events

    def save(self) -> None:
        self.tree.updated = time.time()
        trees_dir(self.state_dir).mkdir(parents=True, exist_ok=True)
        atomic_write_json(tree_file(self.state_dir, self.tree.id), self.tree.to_dict())

    def emit(self, kind: str, node: Node | None = None, detail: str = "", **extra) -> None:
        with self._lock:
            self.tree.seq += 1
            ev = {"seq": self.tree.seq, "t": round(time.time(), 3), "tree": self.tree.id, "kind": kind,
                  "node": node.id if node else "", "parent": (node.parent if node else ""),
                  "depth": node.depth if node else 0, "goal": _clip(node.goal, 160) if node else "",
                  "status": node.status if node else self.tree.status, "detail": detail,
                  "tree_status": self.tree.status, "phase": self.tree.phase,
                  "spent_usd": self.tree.budget.spent_usd, "calls": self.tree.budget.calls, **extra}
            self.save()
            fp = events_file(self.state_dir, self.tree.id)
            with fp.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(ev, ensure_ascii=False) + "\n")
            if self.chats is not None:
                self.chats.event(kind, node)
            self.on_event(ev)

    # flow

    def run(self) -> Tree:
        """`StillRunning`, with nothing changed, when another process or thread runs this tree."""
        t = self.tree
        if t.status in ("done", "unverified") and t.phase == "end":
            return t
        since = time.time()  # a stop request older than this run is a leftover of a run that died
        with running_lock(self.state_dir, t.id):
            watching = self._watch_stop_requests(since)
            try:
                return self._run()
            finally:
                watching.set()
                clear_stop_request(self.state_dir, t.id)  # under the lock: the next run starts without it

    def _watch_stop_requests(self, since: float) -> threading.Event:
        """Poll for a pause/cancel written by another process (the Desk) while this run holds the lock. Writing the
        tree file from there was undone by this run's next save; this way the run stops itself and saves the status
        the Desk asked for. Set the returned event to stop watching."""
        done = threading.Event()

        def watch() -> None:
            while not done.wait(STOP_POLL):
                req = read_stop_request(self.state_dir, self.tree.id)
                if req is None:
                    continue
                if float(req.get("ts") or 0) < since:
                    clear_stop_request(self.state_dir, self.tree.id)
                    continue
                self._stop_request = req
                self.cancel_event.set()
                return

        threading.Thread(target=watch, name=f"tree-{self.tree.id}-stop", daemon=True).start()
        return done

    def _run(self) -> Tree:
        t = self.tree
        # a failed tree, or one that ended at the question about its failed steps: retry what did not finish
        if t.phase == "end" and (t.nodes or t.status == "failed"):
            self._reopen()
            t.phase = "plan" if not t.nodes else "leaves"
        t.status, t.reason = "running", ""
        self._stop = self._crash = None
        self._asked_stuck = False
        self._remove_leftovers()  # RAT was killed while steps ran
        for n in [t.root, *t.nodes]:
            if n.status in ("running", "needs_you"):  # a crash or cancel mid-call: that call's work is redone
                n.status = "failed" if n.repair else "waiting"  # a repair is not redone: the project check comes first
        self.emit("tree_start" if t.seq == 0 else "tree_resume", detail=_clip(t.goal, 160))
        try:
            if t.phase == "direct":
                self._direct()
            if t.phase == "plan":
                self._plan()
            while t.phase == "leaves":  # again after a yes to trying the failed steps once more
                self._leaves()
            if t.phase == "root_check":
                self._root_check()
        except _Stop as stop:
            t.status, t.reason = stop.status, stop.reason
            if stop.status == "cancelled" and self._stop_request is not None:  # the Desk's pause or cancel
                t.status = self._stop_request["status"]
                t.reason = str(self._stop_request.get("detail") or t.status)
            for n in [t.root, *t.nodes]:
                if n.status in ("running", "needs_you"):  # stopped mid-step (cap, quota, cancel): not running any more
                    n.status = "waiting"
        except BaseException:  # a crash or Ctrl-C: what was spent since the last event must not be lost
            try:
                with self._lock:
                    self.save()
            except OSError:
                warn("tree %s could not be saved", t.id)
            raise
        if self._ptr is not None and t.nodes:
            self._ptr.root(t.root, [n for n in t.nodes if not n.parent], t.status)
        self.emit("tree_end", detail=t.reason)
        return t

    def _remove_leftovers(self) -> None:
        """Only while no step runs."""
        try:
            leaf_space.remove_leftovers(Path(self.tree.workdir), f"tree-{self.tree.id}-")
        except (OSError, RuntimeError):
            warn("tree %s: leftover worktrees could not be removed", self.tree.id)

    def _cancelled(self) -> bool:
        return self.cancel_event.is_set()

    def _stop_if_cancelled(self) -> None:
        """For what looks like a failure: Ctrl-C in a terminal also ends the git commands running now, and may reach
        them slightly before it sets our cancel event."""
        if self.cancel_event.wait(SIGNAL_GRACE):
            raise _Stop("cancelled", "cancelled")

    def _changed(self, leaf: Node, space: LeafSpace) -> list[str]:
        """The step's changes, once Python's caches are put back."""
        changed = leaf_space.changed_files(space)
        caches = python_caches(leaf, changed)
        leaf_space.put_back(space, caches)
        return [f for f in changed if f not in caches]

    def _ask(self, node: Node, kind: str, question: str) -> bool:
        """Wait for the user ("needs you" on the node and the tree); False at once when nobody can be asked."""
        if self.hooks.ask is None:
            return False
        with self._questions:
            if self._cancelled():  # while this one waited for its turn
                raise _Stop("cancelled", "cancelled")
            before, tree_before = node.status, self.tree.status
            node.status, self.tree.status = "needs_you", "needs_you"
            self.emit("needs_you", node, question, ask=kind)
            try:
                yes = bool(self.hooks.ask(kind, question))
            finally:
                node.status, self.tree.status = before, tree_before
            if self._cancelled():
                raise _Stop("cancelled", "cancelled")
            self.emit("answered", node, "approved" if yes else "declined", ask=kind)
            return yes

    def _need_yes(self, node: Node, kind: str, question: str, otherwise: _Stop) -> None:
        """Ask, and stop with `otherwise` on a no. Hold `_questions`: a no to one step answers for the others too."""
        if self._stop is None and self._ask(node, kind, question):
            return
        self._stop = self._stop or otherwise
        raise _Stop(self._stop.status, self._stop.reason)

    def _call(self, node: Node, role: str, mode: str, prompt: str, session: str = "",
              space: LeafSpace | None = None) -> CallResult:
        if self._cancelled():
            raise _Stop("cancelled", "cancelled")
        if self.tree.budget.stop_reason() is not None:
            with self._questions:
                if (why := self.tree.budget.stop_reason()) is not None:  # not raised by another step's yes meanwhile
                    self._need_yes(node, "budget", f"{why}. Double the cap and go on?", _Stop("stopped", why))
                    self.emit("budget_raised", node, f"cap now {self.tree.budget.raise_cap()}")
        meta = {"tree_id": self.tree.id, "node_id": node.id,
                "parent_id": "" if node.id == "root" else (node.parent or "root"), "role": role}
        token = _CALL_SCOPE.set(meta)
        if session:  # "__NEW__": save this call's session; "fork:<id>": start from a copy of session <id>
            meta = dict(meta, session=session)
        if space is not None:
            meta = dict(meta, workdir=space.path)
        try:
            t0 = time.monotonic()
            res = self.hooks.call(prompt, role, mode, dict(meta))
            if res.blocked:
                node.lane = res.lane or node.lane
                with self._questions:
                    self._need_yes(node, "quota", f"{res.blocked}. Run this call anyway?", _Stop("paused", res.blocked))
                t0 = time.monotonic()
                res = self.hooks.call(prompt, role, mode, dict(meta, over_floor=True))
        finally:
            _CALL_SCOPE.reset(token)
        node.calls += 1
        node.seconds = round(node.seconds + time.monotonic() - t0, 2)
        node.cost_usd = round(node.cost_usd + (res.cost_usd or 0.0), 6)
        node.tokens += res.tokens or 0
        node.model = res.model or node.model
        node.lane = res.lane or node.lane
        for pct in self.tree.budget.charge(res.cost_usd, res.tokens):
            b = self.tree.budget
            self.emit("budget_warning", node,
                      f"{pct}% of the cap used: ${b.spent_usd:.2f} of ${b.max_usd:.2f}, "
                      f"{b.spent_tokens:,} of {b.max_tokens:,} tokens")
        if res.cancelled or self._cancelled():
            node.status = "waiting"
            raise _Stop("cancelled", "cancelled")
        return res

    def _run_agent(self, node: Node, prompt: str, check: str, space: LeafSpace | None = None) -> bool:
        """One build call for `node`, then its check. Records the diff summary and error lines; True if it passed.
        In a space it also fails when it changed a file that is not one of the step's."""
        ok = False
        try:
            ok = self._agent_and_check(node, prompt, check, space)
            return ok
        finally:
            if space is not None:  # what is kept outlives the space
                workdir = Path(self.tree.workdir)
                node.error_lines = [envfile.text_from_space(ln, workdir, space.path) for ln in node.error_lines]
                node.result = envfile.text_from_space(node.result, workdir, space.path)
            answer, change = self._answers.pop(node.id, (None, ""))
            if self.chats is not None and answer is not None:
                if space is not None:
                    answer = replace(answer, text=envfile.text_from_space(answer.text, workdir, space.path))
                self.chats.attempt(node, answer, ok, change if ok or space is None else "")

    def _agent_and_check(self, node: Node, prompt: str, check: str, space: LeafSpace | None) -> bool:
        node.status, node.attempts = "running", node.attempts + 1
        self.emit("node_start", node, f"attempt {node.attempts}")
        before = self.hooks.snapshot() if space is None else None
        fork = f"fork:{self.tree.explore_session}" if self.tree.fork and self.tree.explore_session and node.id != "root" else ""
        res = self._call(node, "leaf", "build", prompt, session=fork, space=space)
        change = ""
        after = self.hooks.snapshot() if space is None else None
        outside: list[str] = []
        by_links: list[str] = []
        lost: list[str] = []  # files the step made that will not be merged
        if space is not None:
            changed = self._changed(node, space)
            outside = files_outside(node, changed)
            by_links, lost = leaf_space.replaced_by_links(space), leaf_space.not_taken(space)
            node.changed_files = [_printable(f) for f in changed]
            change = leaf_space.patch(space).decode("utf-8", "replace")
            node.diff_stat = diff_stat(change)[1]
        elif before and after:
            change = self.hooks.diff(before, after)
            files, stat = diff_stat(change)
            node.changed_files = sorted(set(node.changed_files) | set(files))
            node.diff_stat = stat or node.diff_stat
        self._answers[node.id] = (res, change)
        self._last[node.id] = (res, change, None)
        if not res.ok:
            node.error_lines = error_lines(res.error or res.text)
            node.result = _clip(res.error or "the agent did not finish", 200)
            return False
        if outside:
            node.error_lines = [f"changed {_printable(f)}, which is not one of this step's files" for f in outside[:20]]
            node.result = _clip(node.error_lines[0], 200)
            return False
        if by_links:
            node.error_lines = [f"replaced {_printable(f)} by a link to a file of the user's, which cannot be merged"
                                for f in by_links[:20]]
            node.result = _clip(node.error_lines[0], 200)
            return False
        keys = [f for f in lost if leaf_space.is_key_file(f)]
        if declared := [f for f in keys if node.files and f not in files_outside(node, keys)]:
            node.error_lines = [f"changed {_printable(f)}, a file for keys that git ignores: RAT never takes one over, "
                                "so it must be changed by hand" for f in declared[:20]]
            node.result = _clip(node.error_lines[0], 200)
            return False
        note = _not_taken_note(lost) if lost else ""
        # work in a git repository of its own is not build output, unless that folder is ignored too
        in_repo = any(f.endswith("/") and not leaf_space.any_ignored(space.path, [f.rstrip("/")]) for f in lost)
        if lost and set(changed) <= {f.rstrip("/") for f in lost} and (in_repo or not self._holds_without(check)):
            node.error_lines = [note]  # nothing else to show for its work
            node.result = _clip(note, 200)
            return False
        note = note and f"; {note}"
        if not check:
            node.error_lines = []
            node.result = _clip(res.text.strip().splitlines()[-1] if res.text.strip() else "finished", 200) + note
            return True
        if space is None:
            out = self.hooks.check(check)
        else:
            out = self.hooks.check(envfile.command_in_space(check, Path(self.tree.workdir), space.path), space.path)
            # what the check itself wrote (caches, reports) is neither the step's change nor its fault
            leaf_space.put_back(space, files_outside(node, self._changed(node, space)))
            if not out.passed:  # the step is tried again in this space
                space.by_checks |= set(leaf_space.not_taken(space)) - set(lost)
        self._last[node.id] = (res, change, out.output)
        if not out.passed and self._cancelled():  # the cancel ended the check
            raise _Stop("cancelled", "cancelled")
        if out.passed:
            node.error_lines = []
            node.result = f"check passed: {_clip(check, 120)}{note}"
            return True
        node.error_lines = error_lines(out.output)
        node.result = f"check failed (exit {out.exit_code}): {_clip(check, 120)}"
        return False

    def _holds_without(self, check: str) -> bool:
        """Whether a step that changed nothing the folder gets is done all the same: its check passes there."""
        if not check:
            return True
        with self._spaces:  # no other step is half merged meanwhile
            out = self.hooks.check(check)
        if not out.passed and self._cancelled():  # the cancel ended the check
            raise _Stop("cancelled", "cancelled")
        return out.passed

    def _snapshot_start(self) -> None:
        """Keep the folder as it is before any work, for the proof."""
        t = self.tree
        if self.hooks.prove is None or not t.root_check or t.start_tree or t.root.attempts:
            return  # attempts without a start: a tree saved by an older RAT, whose start is gone
        try:
            t.start_tree = self.hooks.snapshot() or ""
        except OSError:
            warn("tree %s: no snapshot of the start, so its result will not be proven", t.id)

    def _direct(self) -> None:
        t = self.tree
        self._snapshot_start()
        if t.force_split:
            t.root.status = "skipped"
            t.root.result = "split forced"
            t.phase = "plan"
            self.emit("node_end", t.root, "split forced: no direct attempt")
            return
        t.root.goal = t.goal
        ok = self._run_agent(t.root, t.goal, t.root_check)
        if ok and not t.root_check:
            t.root.status = "done"
            t.phase = "end"
            self.emit("node_end", t.root, "finished; no check command, so unverified")
            raise _Stop("unverified", "no project check command: the result is unverified")
        t.root.status = "done" if ok else "failed"
        self.emit("node_end", t.root, t.root.result)
        if ok:
            self._end_passed()
        t.phase = "plan"

    def _plan(self) -> None:
        t = self.tree
        opening, direct, redo = "Plan this task as a small tree of steps.", "", ""
        if not t.force_split:  # the root's status does not tell: a cancel during this call makes it "waiting"
            opening = "A direct attempt at this task did not pass its check. Plan the rest as a small tree of steps."
            redo = "\n- Do not redo what the direct attempt already got right."
            direct = ("The direct attempt failed with:\n" + "\n".join(t.root.error_lines[:20])
                      + (f"\nIt changed: {t.root.diff_stat}" if t.root.diff_stat else "") + "\n")
        schema = json.dumps(PLAN_SCHEMA, separators=(",", ":"))
        planner = Node(id="plan", goal="plan the tree")
        self.emit("plan_start", planner)
        res = self._call(t.root, "planner", "plan", PLAN_PROMPT.format(
            opening=opening, goal=t.goal, direct=direct, schema=schema, max_leaves=MAX_LEAVES, redo=redo),
            session="__NEW__" if t.fork else "")
        text = res.text
        if t.fork and res.session_id:
            t.explore_session = res.session_id
        nodes, why, errors = parse_plan(text)
        if nodes is None:
            self.emit("plan_invalid", planner, "; ".join(errors)[:300])
            text = self._call(t.root, "planner", "plan", REPAIR_PROMPT.format(
                errors="\n".join(f"- {e}" for e in errors), answer=text[:4000], schema=schema)).text
            nodes, why, errors = parse_plan(text)
        if nodes is None:
            t.phase = "end"
            self.emit("plan_invalid", planner, "; ".join(errors)[:300])
            raise _Stop("failed", "the planner gave no valid plan after one repair: " + "; ".join(errors)[:200])
        notes = serialize_writers(nodes)
        t.nodes, t.plan_why, t.phase = nodes, why, "leaves"
        self.emit("plan_end", planner, f"{len(t.leaves())} leaves" + (f": {why}" if why else "")
                  + (f"; leaves fork session {t.explore_session[:8]}" if t.fork and t.explore_session else ""))
        for note in notes:
            self.emit("plan_note", planner, note)

    def _leaves(self) -> None:
        """Run the steps: every one that may start does, up to `parallel` at once, each on a thread of its own. The
        phase is still "leaves" afterwards when failed steps are to be tried again."""
        t = self.tree
        with self._lock:
            serialize_writers(self._unfinished())  # a tree saved by an older RAT has no order between its steps
        workdir = Path(t.workdir)
        self._isolate = self.hooks.open_space is not None and not t.fork
        try:  # a worktree does not hold the files of a submodule
            if self._isolate and leaf_space.in_other_repo(workdir, [f for n in t.leaves() for f in n.files]):
                self._isolate = False
        except RuntimeError:
            self._stop_if_cancelled()
            raise
        self._stashed = leaf_space.stashed(workdir) or []
        running: set[str] = set()  # a step's thread takes its id out, then wakes this one
        ended: queue.SimpleQueue[None] = queue.SimpleQueue()
        try:
            while True:
                busy = bool(running)  # read first: a step that ends from here on still has its wake-up to come
                self._settle()
                # read before a step is taken: once a step finds the folder can have no spaces, only one runs at a time
                while True:
                    isolate = self._isolate
                    if (leaf := self._take_next(running)) is None:
                        break
                    self._start(leaf, isolate, running, ended)
                    busy = True
                if not busy:
                    break
                ended.get()
        except BaseException:  # Ctrl-C here, or a listener that raised: end the steps and close their spaces first
            self.cancel_event.set()
            while running:
                ended.get()
            self._remove_leftovers()
            self._restore_stash()
            raise
        if self._cancelled():  # the same Ctrl-C may have ended the git command that removes a worktree
            self._remove_leftovers()
            self._restore_stash()
        if self._crash is not None:
            raise self._crash
        if self._stop is not None:
            raise self._stop
        unfinished = [n.id for n in t.leaves() if n.status != "done"]
        if not unfinished:
            t.phase = "root_check"
        elif not self._try_again(unfinished):
            raise _Stop("failed", f"leaves not done: {', '.join(unfinished)}")

    def _try_again(self, unfinished: list[str]) -> bool:
        """Ask, once per run, whether to run the failed steps again; on a yes they wait again, with a new replan."""
        t = self.tree
        t.phase = "end"  # before the question: when the run ends there, a resume retries these steps
        failed = next((n for n in t.leaves() if n.status == "failed"), None)
        if failed is None or self._asked_stuck:
            return False
        self._asked_stuck = True
        why = _clip(next(iter(failed.error_lines), failed.result), 120).rstrip(".:")
        if not self._ask(failed, "stuck", f"{', '.join(unfinished)} could not be finished: {why}. Try them again?"):
            return False
        with self._lock:
            self._reopen()
            t.phase = "leaves"
        return True

    def _reopen(self) -> None:
        """Failed and skipped steps wait again, with a new replan, and so do the groups that failed with them."""
        for n in self.tree.nodes:
            if n.status in ("failed", "skipped") and not n.repair:
                n.status, n.replans = "waiting", 0

    def _unfinished(self) -> list[Node]:
        """The nodes that still matter for the order. An ended step holds nobody back, so an order that runs through
        one (a, then b, then c, with b done) must not count: a and c would start together after a resume."""
        return [n for n in self.tree.nodes if n.group or n.status not in ENDED]

    def _take_next(self, running: set[str]) -> Node | None:
        """The next step to start, marked running; None when none may start now."""
        with self._lock:
            if self._cancelled():
                self._stop = self._stop or _Stop("cancelled", "cancelled")
            if self._stop is not None or self._crash is not None:
                return None
            if len(running) >= (max(1, self.tree.parallel) if self._isolate else 1):
                return None
            # a step sent back to waiting is still in `running` until its old space is closed
            leaf = next((n for n in ready_leaves(self.tree.nodes) if n.id not in running), None)
            if leaf is not None:
                leaf.status = "running"
            return leaf

    def _settle(self) -> None:
        """Mark what the ended steps decide: whatever depends on a failed one is skipped, finished groups close."""
        t = self.tree
        with self._lock:
            again = True
            while again:
                again = False
                for leaf in t.leaves():
                    bad = [d for d in _leaf_deps(t.nodes, leaf) if self._node(d).status in ("failed", "skipped")]
                    if leaf.status != "waiting" or not bad:
                        continue
                    leaf.status, again = "skipped", True
                    leaf.result = f"skipped: {', '.join(sorted(bad))} did not finish"
                    self.emit("node_end", leaf, leaf.result)
            self._close_groups()

    def _start(self, leaf: Node, isolate: bool, running: set[str], ended: queue.SimpleQueue[None]) -> None:
        claim = threading.Lock()  # taken once: by the step's thread, or here when that thread will not come
        thread = threading.Thread(target=contextvars.copy_context().run, daemon=True, name=f"rat-step-{leaf.id}",
                                  args=(self._work, leaf, isolate, claim, running, ended))
        try:
            running.add(leaf.id)
            thread.start()
        except BaseException:  # no thread left, or Ctrl-C, which can come before or after the thread began
            if claim.acquire(blocking=False):
                running.discard(leaf.id)
            raise

    def _work(self, leaf: Node, isolate: bool, claim: threading.Lock, running: set[str],
              ended: queue.SimpleQueue[None]) -> None:
        """A step's thread. It always reports its end: the scheduler waits for that."""
        if not claim.acquire(blocking=False):
            return
        try:
            self._step(leaf, isolate)
        except _Stop as stop:
            with self._lock:
                leaf.status = "waiting"
                self._stop = self._stop or stop
        except BaseException as exc:  # noqa: BLE001 - raised again by the scheduler, once the other steps have ended
            with self._lock:
                self._crash = self._crash or exc
        finally:
            running.discard(leaf.id)
            ended.put(None)

    def _step(self, leaf: Node, isolate: bool) -> None:
        """One step in one space: attempt, replan, second attempt. It ends done or failed, or waiting when it must
        start again: in a fresh space, after another step, or in the folder itself."""
        t = self.tree
        finished = [n for n in t.leaves() if n.status == "done"]  # merged before the space is made
        in_space = {n.id for n in finished}
        space: LeafSpace | None = None
        outcome = "failed"
        try:
            try:
                if isolate:
                    with self._spaces:
                        space = self.hooks.open_space(leaf, [f for n in finished for f in n.files])
                    if space is None:  # not a git repository, no commit yet, or a folder that git ignores
                        self._stop_if_cancelled()
                        with self._lock:
                            self._isolate, leaf.status = False, "waiting"
                        return
                outcome = self._attempt(leaf, space)
                if outcome == "stale" and space is not None:
                    outcome, space = self._rebase(leaf, space)
                if outcome != "passed" and leaf.replans < MAX_REPLANS_PER_LEAF and \
                        self._replan(leaf, space, in_space, unmerged=outcome == "unmerged"):
                    if leaf.status == "waiting":
                        return
                    if space is not None:  # stray files the replacement does not name would fail it again
                        leaf_space.put_back(space, files_outside(leaf, self._changed(leaf, space)))
                    outcome = self._attempt(leaf, space)
            except _Stop:  # a cap or a cancel: the step starts over in a new space after a resume
                if space is not None:
                    self._keep_patch(leaf, space)
                raise
            except Exception as exc:  # noqa: BLE001 - git, the agent CLI or a bug: this step failed, the others go on
                self._stop_if_cancelled()
                self._record_error(leaf, exc)
            if outcome != "passed" and space is not None:
                self._keep_patch(leaf, space)
        finally:
            if space is not None:
                try:
                    leaf_space.close(space)
                except (OSError, RuntimeError):
                    warn("tree %s: the worktree of step %s could not be removed", t.id, leaf.id)
            self._restore_stash(leaf)
        with self._lock:  # what depends on this step starts, or is skipped, only after its event
            leaf.status = "done" if outcome == "passed" else "failed"
            self.emit("node_end", leaf, leaf.result)

    def _restore_stash(self, leaf: Node | None = None) -> None:
        """Put back what a step took from the user's stash with `git stash pop` or `drop`."""
        try:
            back = leaf_space.restore_stash(Path(self.tree.workdir), self._stashed)
        except (OSError, RuntimeError) as exc:
            warn("tree %s: %s", self.tree.id, exc)
            return
        if back:
            self.emit("stash_restored", leaf, f"put back what a step took from your git stash: {'; '.join(back)}")

    def _record_error(self, node: Node, exc: Exception) -> None:
        warn("tree %s: step %s raised", self.tree.id, node.id)
        known = isinstance(exc, (RuntimeError, OSError)) and str(exc)
        reason = str(exc) if known else f"{type(exc).__name__}: {exc}"
        node.error_lines, node.result = error_lines(reason), _clip(reason, 200)

    def _attempt(self, leaf: Node, space: LeafSpace | None, rebase: bool = True) -> str:
        """passed | failed | unmerged | stale (RAT_PTR=1: what it read changed in the folder meanwhile; run it again)"""
        link, report = self._ptr, None
        brief = link.brief(leaf, space, sorted(_leaf_deps(self.tree.nodes, leaf)), leaf.parent) if link else ""
        prompt = leaf_prompt(self.tree, leaf, space.path if space is not None else None, brief=brief)
        with link.session(leaf, space) if link else nullcontext():
            ran = self._run_agent(leaf, prompt, leaf.check, space)
        if link is not None:
            res, change, check = self._last.pop(leaf.id, (None, "", None))
            report = link.collect(leaf, space, ran, self._cancelled(), prompt, res.text if res else "", change, check)
        if not ran:
            self._stop_if_cancelled()
            return "failed"
        if space is None:
            return "passed"
        if link is not None and (sr := link.gate(leaf, report)) is not None and sr.verdict == "stale_relevant":
            if rebase and ptr_settings.rebase() and leaf.replans < MAX_REPLANS_PER_LEAF and link.prepare_rebase(leaf, sr):
                return "stale"
            self.emit("ptr_stale", leaf, f"stale: {', '.join(sr.relevant[:5])} changed after it read them")
        with self._spaces:
            merged, why = leaf_space.merge(space)
        if merged:
            return "passed"
        self._stop_if_cancelled()
        leaf.error_lines = ["this step's changes could not be merged into the folder:", *error_lines(why)]
        leaf.result = _clip(f"could not merge into the folder: {why}", 200)
        return "unmerged"

    def _rebase(self, leaf: Node, space: LeafSpace) -> tuple[str, LeafSpace]:
        """RAT_PTR=1: what the step read changed in the folder while it ran. Run it once more, in a fresh space from the
        folder now, with the diff and its previous report; then it is merged whatever the check before merging says."""
        leaf.replans += 1
        self.emit("ptr_rebase", leaf, leaf.stale)
        finished = [f for n in self.tree.leaves() if n.status == "done" for f in n.files]
        with self._spaces:
            fresh = self.hooks.open_space(leaf, finished) if self.hooks.open_space else None
        if fresh is None:
            return self._attempt(leaf, space, rebase=False), space
        try:
            leaf_space.close(space)
        except (OSError, RuntimeError):
            warn("tree %s: the worktree of step %s could not be removed", self.tree.id, leaf.id)
        outcome = self._attempt(leaf, fresh, rebase=False)
        if self._ptr is not None:
            self._ptr.rebased(leaf, outcome)
        return outcome, fresh

    def _keep_patch(self, leaf: Node, space: LeafSpace) -> None:
        """Save a failed step's changes next to the tree file; its result says where."""
        fp = trees_dir(self.state_dir) / f"{self.tree.id}.{leaf.id}.patch"
        try:
            if data := leaf_space.patch(space):
                fp.write_bytes(data)
                leaf.result = f"{leaf.result or 'not finished'}; its changes are in {fp}"
        except (OSError, RuntimeError) as exc:
            leaf.result = f"{leaf.result or 'not finished'}; its changes could not be saved: {_clip(str(exc), 120)}"

    def _close_groups(self) -> None:
        for g in self.tree.nodes:
            if not g.group or g.status in ENDED:
                continue
            kids = [n for n in self.tree.nodes if n.parent == g.id]
            if all(k.status == "done" for k in kids):
                g.status, g.result = "done", f"{len(kids)} children done"
            elif all(k.status in ENDED for k in kids):
                g.status, g.result = "failed", "a child did not finish"
            else:
                continue
            if self._ptr is not None:
                self._ptr.group(g, kids)
            self.emit("node_end", g, g.result)

    def _replan(self, leaf: Node, space: LeafSpace | None, in_space: set[str], unmerged: bool) -> bool:
        """Ask for a replacement of this one step; False when there is none to use. The step is left `waiting` when
        it cannot go on in `space`, which holds the results of the steps `in_space`."""
        t = self.tree
        self.emit("replan_start", leaf, "; ".join(leaf.error_lines[:3])[:200])
        finished = ", ".join(n.id for n in t.leaves() if n.status == "done") or "none"
        workdir = Path(t.workdir)

        def here(text: str) -> str:  # the planner looks at the space
            return text if space is None else envfile.text_in_space(text, workdir, space.path)

        check = leaf.check if space is None else envfile.command_in_space(leaf.check, workdir, space.path)
        text = self._call(leaf, "planner", "plan", REPLAN_PROMPT.format(
            goal=here(_clip(t.goal, 600)), leaf=here(leaf.goal), check=check or "(none)",
            errors="\n".join(map(here, leaf.error_lines)), finished=finished, id=leaf.id,
            schema=json.dumps(LEAF_SCHEMA, separators=(",", ":"))), space=space).text
        leaf.replans += 1  # not before: a cap or a cancel here leaves the step its replan
        objs = list(_json_objects(text))
        obj = next((o for o in objs if "goal" in o or "give_up" in o), None)
        if obj is None or obj.get("give_up") or _schema_errors(obj, LEAF_SCHEMA) or obj.get("id") != leaf.id:
            self.emit("replan_end", leaf, "no usable replacement")
            return False
        new = _node(obj, parent=leaf.parent, group=False)
        if space is not None:  # the step may go on in another space
            new.goal, new.no_check = (envfile.text_from_space(s, workdir, space.path) for s in (new.goal, new.no_check))
            new.check = envfile.command_from_space(new.check, workdir, space.path)
        if errors := leaf_errors(new):
            self.emit("replan_end", leaf, ("replacement refused: " + "; ".join(errors))[:200])
            return False
        known = {n.id for n in t.nodes}
        if any(d not in known or d == leaf.id for d in new.depends_on):
            self.emit("replan_end", leaf, "replacement depends on an unknown step")
            return False
        in_folder = space is not None and leaf_space.in_other_repo(workdir, new.files)
        started_with = space is None or leaf_space.add_files(space, new.files)
        with self._lock:  # no step starts between the new files and the new order
            if in_folder:  # as in `_leaves`: no space holds those files
                self._isolate = False
            had = _leaf_deps(t.nodes, leaf)
            leaf.goal, leaf.files, leaf.check, leaf.no_check = new.goal, new.files, new.check, new.no_check
            if new.depends_on:
                leaf.depends_on = [d for d in new.depends_on if self._node(d).status == "done"] or leaf.depends_on
            notes = serialize_writers(self._unfinished(),
                                      rank=lambda n: 1 if n is leaf else 2 if n.status == "waiting" else 0)
            missing = any(n.status == "done" and n.id not in in_space and may_overlap(leaf, n) for n in t.leaves())
            fresh = space is not None and (unmerged or missing or in_folder or not started_with
                                           or bool(_leaf_deps(t.nodes, leaf) - had))
            leaf.status = "waiting"
            if not fresh and any(n is leaf for n in ready_leaves(t.nodes)):
                leaf.status = "running"
            self.emit("replan_end", leaf, _clip(leaf.goal, 160))
            for note in notes:
                self.emit("plan_note", leaf, note)
        return True

    def _root_check(self) -> None:
        """The project check decides the tree. While it fails, a repair and the check again, `MAX_FIX_ROUNDS` times.
        The phase stays "root_check" until the tree is decided, so a resume starts with the check."""
        t = self.tree
        if not t.root_check:
            t.phase = "end"
            raise _Stop("unverified", "all leaves done; no project check command, so the result is unverified")
        rounds = 0
        while True:
            if self._cancelled():
                raise _Stop("cancelled", "cancelled")
            out = self.hooks.check(t.root_check)
            if self._ptr is not None:
                self._ptr.root_check = out.output
            if not out.passed:
                self._stop_if_cancelled()
            self.emit("root_check", t.root, ("passed" if out.passed else f"failed (exit {out.exit_code})"))
            if out.passed:
                self._end_passed()
            lines = error_lines(out.output)
            if rounds == MAX_FIX_ROUNDS:
                t.phase, t.root.error_lines = "end", lines
                raise _Stop("failed", f"root check failed (exit {out.exit_code}): " + (lines[-1] if lines else ""))
            rounds += 1
            self._fix(out.exit_code, lines)

    def _end_passed(self) -> NoReturn:
        """The project check passed. End the tree, and say whether a test fails without the change."""
        t = self.tree
        status, found = "done", ""
        if self.hooks.prove is not None and t.start_tree:
            t.phase = "root_check"  # where a resume starts when the proof is cut short
            self.emit("proof_start")
            try:
                proof = self.hooks.prove(t.start_tree, t.root_check)
            except Exception:  # noqa: BLE001 - the check has passed; no trouble here may fail the work
                warn("tree %s: the proof raised", t.id)
                proof = "unknown"
            finally:
                self._remove_leftovers()  # the same Ctrl-C may have ended the git command that removes a worktree
            if proof == "unknown":
                self._stop_if_cancelled()
            if self._cancelled():
                raise _Stop("cancelled", "cancelled")
            if proof == "no_change" and leaf_space.any_ignored(
                    Path(t.workdir), [f for n in t.leaves() if n.status == "done" for f in n.changed_files]):
                proof = "unknown"  # the steps' files were merged, but git shows no change in them
            t.proof = proof
            status, found = PROOF_ENDS[proof]
        t.phase = "end"
        # what was found comes before the command, which may be longer than a row
        raise _Stop(status, f"root check passed{f' ({found})' if found else ''}: {_clip(t.root_check, 120)}")

    def _fix(self, exit_code: int, errors: list[str]) -> None:
        """One repair call, alone and in the folder. It ends done or failed, never waiting: a resume does not run it
        again. Whether it helped is for the project check to say."""
        t = self.tree
        last = max((int(m[1]) for n in t.nodes if (m := re.fullmatch(r"fix(\d+)", n.id))), default=0)
        fix = f"fix{last + 1}"  # in the goal too: the shell's task list tells tasks apart by their goal
        node = Node(id=fix, goal=_clip(f"make the project check pass ({fix}): {t.root_check}", 56),
                    no_check="the project check runs again after it", repair=True, status="running", error_lines=errors)
        with self._lock:
            t.nodes.append(node)
        ok = False
        try:
            try:
                ok = self._run_agent(node, fix_prompt(t, exit_code, errors), "")
                if not ok:
                    self._stop_if_cancelled()
            except _Stop:
                raise
            except Exception as exc:  # noqa: BLE001 - as for a step: the agent CLI or a bug fails this repair only
                self._stop_if_cancelled()
                self._record_error(node, exc)
        except _Stop as stop:
            node.status, node.result = "failed", _clip(f"ended early: {stop.reason}", 200)
            self.emit("node_end", node, node.result)
            raise
        node.status = "done" if ok else "failed"
        self.emit("node_end", node, node.result)

    def _node(self, node_id: str) -> Node:
        return next(n for n in self.tree.nodes if n.id == node_id)


class _Stop(Exception):
    def __init__(self, status: str, reason: str) -> None:
        super().__init__(reason)
        self.status, self.reason = status, reason


# ── entry points ─────────────────────────────────────────────────────────────

def new_tree(goal: str, workdir: Path, root_check: str = "", force_split: bool = False,
             max_usd: float | None = None, max_tokens: int | None = None, fork: bool = False,
             parallel: int = DEFAULT_PARALLEL) -> Tree:
    return Tree(id=uuid.uuid4().hex[:10], goal=goal, workdir=str(workdir), root_check=root_check or "",
                force_split=force_split, fork=fork, parallel=parallel,
                budget=TreeBudget(max_usd=DEFAULT_MAX_USD if max_usd is None else float(max_usd),
                                  max_tokens=DEFAULT_MAX_TOKENS if max_tokens is None else int(max_tokens)))


def default_planner(engine, prompt: str) -> str:
    """Plan on `agy-cheap` when `agy` is installed, healthy and among the user's lanes, else route normally."""
    if shutil.which("agy") and any(canonical(name).startswith("agy-") for name in engine.cfg.default_order):
        probe = getattr(engine, "probe_runtimes", None)
        if not callable(probe):
            return "agy-cheap"
        probed = probe()
        if any(r.name in ("agy-gemini", "agy-claude") and r.available and r.healthy for r in probed):
            return "agy-cheap"
        return engine.choose_agent(prompt=prompt, runtimes=probed).agent
    return engine.choose_agent(prompt=prompt).agent


def _is_local(lane: str) -> bool:
    return canonical(lane) == "ollama"


def lane_with_quota(engine, lane: str, role: str) -> tuple[str, str]:
    """The lane a call that routing sent to `lane` runs on, and why it cannot run now ("" when it can). When `lane` is
    under the quota floor or the local model, the first healthy cloud lane of the default order takes the call."""
    why = quota_floor_reason(engine, lane)
    if not why and not _is_local(lane):
        return lane, ""
    probed = {r.name: r for r in engine.probe_runtimes() if r.available and not _is_local(r.name)}
    cloud = [probed[n] for n in engine.cfg.default_order if n in probed]
    for r in cloud:
        if r.healthy and not quota_floor_reason(engine, r.name):
            return r.name, ""
    if why or not cloud:  # not cloud: the local model is all that rat routes to here
        return lane, why
    out = next((r for r in cloud if r.name in ("agy-gemini", "agy-claude")), None) if role == "planner" else None
    lane = "agy-cheap" if out else cloud[0].name  # default_planner takes agy-cheap first
    return lane, quota_floor_reason(engine, lane) or f"{lane} is not ready: {(out or cloud[0]).note}"


def engine_hooks(engine, workdir: Path, planner: str | None = None, builder: str | None = None,
                 cancel_event: threading.Event | None = None, check_timeout: float | None = None,
                 ask: Callable[[str, str], bool] | None = None, quota_floor: bool = True, tree_id: str = "") -> Hooks:
    """Wire a tree to a `WakeupEngine`: planner calls run in plan mode, the direct attempt in build mode in `workdir`
    itself, leaves in build mode in a worktree each (in `workdir` when it can have none).
    After a build call the `on_turn_complete` hooks run, and a failed hook fails the call. Checks run through
    `verifier.run_check`. With `quota_floor`, a call whose lane is under the quota floor is not made (`blocked`);
    a lane nobody named first gives way to a healthy cloud lane, as the local model does (`lane_with_quota`)."""
    from rat.hooks import run_hooks
    from rat.proof import prove_change
    from rat.turn_budget import claude_default_model
    from rat.verifier import run_check
    from rat.worktree import diff_between, snapshot_tree

    timeout = float(check_timeout or getattr(getattr(engine, "cfg", None), "default_timeout", 300.0))

    def call(prompt: str, role: str, mode: str, meta: dict) -> CallResult:
        lane = (planner or default_planner(engine, prompt)) if role == "planner" else \
            (builder or engine.choose_agent(prompt=prompt).agent)
        approved = meta.pop("over_floor", False)
        if quota_floor:
            if planner if role == "planner" else builder:
                why = quota_floor_reason(engine, lane)  # a named lane is never swapped
            else:
                lane, why = lane_with_quota(engine, lane, role)
            if why and not approved:
                return CallResult(text="", ok=False, blocked=why, lane=lane)
        session = meta.pop("session", "")
        space = meta.pop("workdir", None)
        run_dir = space or workdir
        kw: dict = {"use_worktree": False, "mode": mode, "call_meta": meta}
        if mode == "plan" and canonical(lane) == "claude" and claude_default_model() == "haiku":
            kw["model"] = HAIKU
        if session:
            kw["conversation_id"] = session
        if space is not None:
            kw["record_workdir"] = workdir
        if cancel_event is not None:
            kw["cancel_event"] = cancel_event
        with envfile.use_space(workdir, space):
            out = engine.execute_once(lane, prompt, run_dir, **kw)
        r = out.result
        tokens = getattr(r, "total_tokens", None)
        if tokens is None:
            tokens = getattr(r, "tokens", None)
        cancelled = bool(getattr(r, "cancelled", False)) or bool(cancel_event is not None and cancel_event.is_set())
        error = ""
        if not cancelled and r.exit_code != 0:
            error = f"execution failed (exit {r.exit_code})\n{(getattr(r, 'stderr', '') or '')[-2000:]}"
        if not cancelled and not error and mode == "build":
            changed = bool((getattr(r, "diff", "") or "").strip())
            with envfile.use_space(workdir, space):
                failed = [h for h in run_hooks("on_turn_complete", workdir, changed=changed, mode=mode,
                                               extra_env={"RAT_AGENT": lane}, cwd=run_dir,
                                               cancel_event=cancel_event) if not h.passed]
            cancelled = bool(cancel_event is not None and cancel_event.is_set())
            if failed:
                error = "\n".join(f"hook `{h.name}` failed (exit {h.exit_code}): {h.last_line}" for h in failed)
        cost = 0.0 if _is_local(lane) else r.cost_usd  # a local model costs nothing: known, not unpriced
        return CallResult(text=out.response_text or "", ok=not error and not cancelled, cost_usd=cost, tokens=tokens,
                          error=error, cancelled=cancelled,
                          model=str(getattr(r, "model", "") or lane), lane=lane,
                          session_id=(getattr(r, "conversation_id", None) or "") if session else "")

    def check(cmd: str, cwd: Path | None = None) -> CheckOutcome:
        with envfile.use_space(workdir, cwd):
            res = run_check(cmd, cwd or workdir, timeout=timeout, cancel_event=cancel_event)
        return CheckOutcome(passed=res.passed, exit_code=res.exit_code, output=getattr(res, "tail", "") or "")

    def open_space(leaf: Node, finished: list[str]) -> LeafSpace | None:
        # the random end keeps apart ids that make the same folder name ("a.b" and "a_b", or "A" and "a" on macOS)
        return leaf_space.open_space(workdir, f"tree-{tree_id}-{leaf.id}-{uuid.uuid4().hex[:4]}", files=leaf.files,
                                     finished=finished)

    def prove(start_tree: str, cmd: str) -> str:
        return prove_change(workdir, start_tree, cmd, timeout, cancel_event=cancel_event,
                            name=f"tree-{tree_id}-proof-{uuid.uuid4().hex[:4]}")

    return Hooks(call=call, check=check, snapshot=lambda: snapshot_tree(workdir),
                 diff=lambda a, b: diff_between(workdir, a, b), ask=ask, open_space=open_space, prove=prove)


def run_tree(engine, workdir: Path, goal: str | None = None, *, resume_id: str | None = None,
             force_split: bool = False, max_usd: float | None = None, max_tokens: int | None = None,
             planner: str | None = None, builder: str | None = None, on_event=None,
             cancel_event: threading.Event | None = None, state_dir: Path | None = None,
             hooks: Hooks | None = None, ask: Callable[[str, str], bool] | None = None,
             quota_floor: bool = True, fork: bool = False, parallel: int | None = None, chat_id: str = "") -> Tree:
    """The one code path behind `/tree` and `rat tree`: start a tree for `goal`, or resume `resume_id`. `fork` is
    the shared-cache experiment (docs/EXPERIMENTS.md): leaves start from a fork of the planner's saved session.
    `chat_id`: the chat a new tree is started in; a resumed one stays where it was."""
    state_dir = Path(state_dir or engine.cfg.state_dir)
    cancel_event = cancel_event or threading.Event()  # Ctrl-C on this thread must reach the steps on theirs
    if resume_id:
        tree = load_tree(state_dir, resume_id)
        with running_lock(state_dir, tree.id):  # read again: a run that has just ended may have saved since
            tree = load_tree(state_dir, tree.id)
        if max_usd is not None:
            tree.budget.max_usd = float(max_usd)
        if max_tokens is not None:
            tree.budget.max_tokens = int(max_tokens)
        if parallel is not None:
            tree.parallel = parallel
        workdir = Path(tree.workdir)
    else:
        check_cmd = engine.store.get_check_cmd(workdir) or ""
        tree = new_tree(goal or "", workdir, check_cmd, force_split, max_usd, max_tokens, fork,
                        parallel=DEFAULT_PARALLEL if parallel is None else parallel)
        tree.chat_id = chat_id
    hooks = hooks or engine_hooks(engine, workdir, planner=planner, builder=builder, cancel_event=cancel_event,
                                  ask=ask, quota_floor=quota_floor, tree_id=tree.id)
    from rat.tree_chats import StepChats

    chats = StepChats(engine.store, workdir, tree) if tree.chat_id else None
    return TreeRun(tree, hooks, state_dir, on_event=on_event, cancel_event=cancel_event, chats=chats).run()


def task_event_bridge(event_queue, session_key: str, also_call: Callable[[dict], None] | None = None, *,
                      quiet: bool = False):
    """An `on_event` callback that also publishes each node event as a `TaskEvent` for the shell's task roster."""
    from rat.runtime import TaskEvent

    kinds = {"node_start": "task", "node_end": "done", "replan_start": "replan", "plan_end": "split"}
    status = {"waiting": "pending", "running": "pending"}

    def _emit(ev: dict) -> None:
        kind = kinds.get(ev["kind"])
        if kind and ev.get("node") and ev.get("goal"):
            event_queue.put(TaskEvent(session_key=session_key, event_kind=kind, goal=ev["goal"][:100],
                                      depth=int(ev.get("depth", 0)), status=status.get(ev["status"], ev["status"]),
                                      detail=str(ev.get("detail", ""))[:120], quiet=quiet))
        if also_call is not None:
            also_call(ev)

    return _emit


# ── shared by /tree and `rat tree` ───────────────────────────────────────────

_MARK = {"done": "✓", "failed": "✗", "skipped": "⊘", "waiting": "·", "running": "▸", "needs_you": "?"}


def format_event(ev: dict) -> str | None:
    """One plain line for an event, or None for events that print nothing."""
    pad = "  " * max(0, int(ev.get("depth", 0)))
    kind, node, detail = ev["kind"], ev.get("node", ""), ev.get("detail", "")
    if kind == "tree_start":
        return f"tree {ev['tree']} · {detail}"
    if kind == "tree_resume":
        return f"resuming tree {ev['tree']} at {ev.get('phase', '')}"
    if kind == "node_start":
        what = "direct attempt" if node == "root" else f"{node}: {ev.get('goal', '')}"
        return f"{pad}▸ {what} ({detail})"
    if kind == "node_end":
        return f"{pad}{_MARK.get(ev['status'], '?')} {node} {ev['status']} · {detail}"
    if kind == "plan_start":
        return "  planning the tree…"
    if kind == "plan_invalid":
        return f"  plan invalid: {detail}"
    if kind == "plan_end":
        return f"  plan: {detail}"
    if kind == "plan_note":
        return f"  order: {detail}"
    if kind == "replan_start":
        return f"{pad}↻ {node} failed, replanning it: {detail}"
    if kind == "replan_end":
        return f"{pad}  new {node}: {detail}"
    if kind == "budget_warning":
        return f"  ! budget: {detail}"
    if kind == "needs_you":
        return f"{pad}? {node} needs you: {detail}"
    if kind == "answered":
        return f"{pad}  {node}: {detail}"
    if kind == "budget_raised":
        return f"  ! budget: {detail}"
    if kind == "stash_restored":
        return f"  ! {detail}"
    if kind == "root_check":
        return f"  root check {detail}"
    if kind == "proof_start":
        return "  running the check on the old code too, with the changed tests…"
    if kind == "tree_end":
        return f"{ev['tree_status']} · {detail} · ${ev.get('spent_usd', 0):.4f} · {ev.get('calls', 0)} call(s)"
    return None


def format_tree(tree: Tree) -> list[str]:
    """The tree as rows: state, id, goal, dollars, seconds."""
    rows = []
    r = tree.root
    rows.append(f"{_MARK.get(r.status, '·')} root  {r.status:8} ${r.cost_usd:.4f} {r.seconds:5.0f}s  {_clip(tree.goal, 70)}")
    for n in tree.nodes:
        pad = "  " * n.depth
        rows.append(f"{pad}{_MARK.get(n.status, '·')} {n.id:6} {n.status:8} ${n.cost_usd:.4f} {n.seconds:5.0f}s  "
                    f"{_clip(n.goal, 70 - 2 * n.depth)}")
    b = tree.budget
    rows.append(f"{tree.status} · ${b.spent_usd:.4f} of ${b.max_usd:.2f} · {b.spent_tokens:,} of {b.max_tokens:,} tokens"
                f" · {b.calls} call(s) · {tree.reason}")
    return rows


def pointer_rows(tree: Tree, color: bool | None = None) -> list[str]:
    """RAT_PTR=1: the tree's reports as a pointer tree (rat.ptr.view), after format_tree; [] otherwise."""
    if not ptr_settings.enabled() or not tree.root.report:
        return []
    from rat.ptr.view import report_tree

    try:
        return ["", *report_tree(Path(tree.workdir), tree.id, notes={n.id: n.stale for n in tree.nodes},
                                 color=color, status=tree.status)]
    except Exception as exc:  # noqa: BLE001 - a view never fails the run it shows
        warn("tree %s: the pointer view failed: %s", tree.id, exc)
        return []


def run_tree_interruptible(engine, workdir: Path, goal: str | None = None, *, on_cancel=None, **kw) -> Tree:
    """`run_tree` on a worker thread; Ctrl-C cancels the tree (it stays resumable) instead of killing the process."""
    cancel = kw.pop("cancel_event", None) or threading.Event()
    out: list[Tree] = []
    errors: list[BaseException] = []
    ended = threading.Event()  # not th.is_alive(): after a Ctrl-C inside th.join() it can be False for a running thread

    def work() -> None:
        try:
            out.append(run_tree(engine, workdir, goal, cancel_event=cancel, **kw))
        except BaseException as exc:  # noqa: BLE001 - re-raised on the caller's thread
            errors.append(exc)
        finally:
            ended.set()

    th = threading.Thread(target=work, daemon=True)
    th.start()
    while not ended.is_set():
        try:
            ended.wait(0.1)
        except KeyboardInterrupt:
            if not cancel.is_set():
                cancel.set()
                if on_cancel is not None:
                    on_cancel()
    if errors:
        raise errors[0]
    return out[0]


def list_trees(state_dir: Path, limit: int = 10) -> list[Tree]:
    files = [f for f in trees_dir(state_dir).glob("*.json")]
    out = []
    for f in sorted(files, key=lambda p: p.stat().st_mtime, reverse=True)[:limit]:
        try:
            out.append(Tree.from_dict(json.loads(f.read_text(encoding="utf-8"))))
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return out


def parse_tree_args(words: list[str]) -> dict:
    """`[resume <id> | list] [--split] [--json] [--max-usd N] [--max-tokens N] [--parallel N] <goal…>` -> options;
    ValueError on misuse."""
    opts: dict = {"split": False, "json": False, "max_usd": None, "max_tokens": None, "parallel": None, "resume": None,
                  "list": False}
    rest: list[str] = []
    it = iter(words)
    for w in it:
        if w == "--split":
            opts["split"] = True
        elif w == "--json":
            opts["json"] = True
        elif w in ("--max-usd", "--max-tokens"):
            val = next(it, None)
            try:
                num = float(val) if w == "--max-usd" else int(val)  # type: ignore[arg-type]
            except (TypeError, ValueError):
                raise ValueError(f"{w} needs a number") from None
            if num <= 0:
                raise ValueError(f"{w} must be above 0")
            opts["max_usd" if w == "--max-usd" else "max_tokens"] = num
        elif w == "--parallel":
            val = next(it, None) or ""
            if not re.fullmatch(r"[1-9]", val) or int(val) > MAX_PARALLEL:
                raise ValueError(f"--parallel needs a number from 1 to {MAX_PARALLEL}")
            opts["parallel"] = int(val)
        else:
            rest.append(w)
    if rest[:1] == ["resume"]:
        if len(rest) != 2:
            raise ValueError("usage: tree resume <id>")
        opts["resume"] = rest[1]
    elif rest == ["list"]:
        opts["list"] = True
    else:
        opts["goal"] = " ".join(rest).strip()
        if not opts["goal"]:
            raise ValueError("usage: tree [--split] [--max-usd N] [--max-tokens N] [--parallel N] <goal> | "
                             "tree resume <id> | tree list")
    return opts
