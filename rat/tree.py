"""/tree: try the goal directly, and only when that fails its check, plan once and run the plan's leaves.

    goal -> direct attempt -> root check passes -> done
                           -> no check command  -> unverified (never "passed")
                           -> check fails       -> one planner call returns the whole tree (JSON schema, one
                                                   repair call) -> leaves run in dependency order, each with its
                                                   own check -> a failed leaf is replanned once, alone
                                                -> the root check runs on the original goal: only it makes the
                                                   tree "done"

Every tree has a dollar and a token cap, checked before each model call, and each call is refused while its lane's
quota is under the floor (`quota_floor_pct`, 15% by default). With an `ask` hook (the shell) the tree then waits for the user:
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
import re
import shutil
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable

from jsonschema import Draft202012Validator

from rat.jsonio import atomic_write_json

TreeStatus = str  # running | needs_you | done | failed | unverified | stopped | paused | cancelled
NodeStatus = str  # waiting | running | needs_you | done | failed | skipped

DEFAULT_MAX_USD = 2.0
DEFAULT_MAX_TOKENS = 4_000_000
UNPRICED_CALL_USD = 0.50  # a call whose dollars nobody reported is charged this, never $0
UNMETERED_CALL_TOKENS = 200_000  # likewise for a call that reported no token count
WARN_AT = (70, 85)
MAX_LEAVES = 8
MAX_CHILDREN = 6
MAX_REPLANS_PER_LEAF = 1


# ── plan schema ──────────────────────────────────────────────────────────────

_LEAF_PROPS = {
    "id": {"type": "string", "pattern": "^[A-Za-z0-9_.-]{1,24}$"},
    "goal": {"type": "string", "minLength": 1},
    "files": {"type": "array", "items": {"type": "string"}},
    "depends_on": {"type": "array", "items": {"type": "string"}},
    "check": {"type": "string"},
}
PLAN_SCHEMA: dict = {
    "type": "object",
    "required": ["leaves"],
    "properties": {
        "why": {"type": "string"},
        "leaves": {"type": "array", "minItems": 1, "maxItems": MAX_LEAVES, "items": {"$ref": "#/$defs/node"}},
    },
    "$defs": {
        "node": {
            "type": "object",
            "required": ["id", "goal"],
            "properties": {
                **_LEAF_PROPS,
                "children": {"type": "array", "minItems": 1, "maxItems": MAX_CHILDREN,
                             "items": {"$ref": "#/$defs/leaf"}},
            },
        },
        "leaf": {"type": "object", "required": ["id", "goal"], "properties": _LEAF_PROPS,
                 "not": {"required": ["children"]}},  # depth 2 at most: a child has no children
    },
}
LEAF_SCHEMA: dict = {"$defs": PLAN_SCHEMA["$defs"], "$ref": "#/$defs/leaf"}


def _json_objects(text: str):
    dec = json.JSONDecoder()
    for m in re.finditer(r"\{", text or ""):
        try:
            obj, _ = dec.raw_decode(text, m.start())
        except ValueError:
            continue
        if isinstance(obj, dict):
            yield obj


def _schema_errors(obj, schema: dict) -> list[str]:
    errs = sorted(Draft202012Validator(schema).iter_errors(obj), key=lambda e: list(e.absolute_path))
    out = []
    for e in errs[:8]:
        where = "/".join(str(p) for p in e.absolute_path) or "(top)"
        if e.validator == "not":
            msg = "a child may not have children (max depth 2)"
        elif e.validator == "maxItems":
            msg = f"{len(e.instance)} items: at most {e.validator_value}"
        else:
            msg = e.message[:160]
        out.append(f"{where}: {msg}")
    return out


@dataclass
class Node:
    id: str
    goal: str
    files: list[str] = field(default_factory=list)
    depends_on: list[str] = field(default_factory=list)
    check: str = ""
    parent: str = ""  # the group this leaf belongs to; "" at depth 1
    group: bool = False  # a node with children: it never runs itself, it is done when its children are
    status: NodeStatus = "waiting"
    attempts: int = 0
    replans: int = 0
    result: str = ""  # one line
    error_lines: list[str] = field(default_factory=list)
    changed_files: list[str] = field(default_factory=list)
    diff_stat: str = ""
    cost_usd: float = 0.0
    tokens: int = 0
    calls: int = 0
    seconds: float = 0.0
    model: str = ""
    lane: str = ""  # the agent lane its last call ran on: decides whether it is billed in tokens of a quota or dollars

    @property
    def depth(self) -> int:
        return 0 if self.id == "root" else (2 if self.parent else 1)


def parse_plan(text: str) -> tuple[list[Node] | None, str, list[str]]:
    """(nodes, why, errors). Nodes come back flat: groups first, then their children, in plan order."""
    objs = list(_json_objects(text))
    if not objs:
        return None, "", ["no JSON object in the answer"]
    obj = next((o for o in objs if "leaves" in o), objs[0])
    errors = _schema_errors(obj, PLAN_SCHEMA)
    if errors:
        return None, "", errors
    nodes: list[Node] = []
    for item in obj["leaves"]:
        kids = item.get("children") or []
        nodes.append(_node(item, parent="", group=bool(kids)))
        nodes.extend(_node(k, parent=item["id"], group=False) for k in kids)
    errors = _graph_errors(nodes)
    if errors:
        return None, "", errors
    return nodes, str(obj.get("why") or "")[:200], []


def _node(item: dict, parent: str, group: bool) -> Node:
    files = []
    for f in item.get("files") or []:
        f = str(f).strip().replace("\\", "/").removeprefix("./")
        if f and f not in files:
            files.append(f)
    deps = [str(d).strip() for d in item.get("depends_on") or [] if str(d).strip()]
    return Node(id=item["id"], goal=item["goal"].strip(), files=files, depends_on=deps,
                check=str(item.get("check") or "").strip(), parent=parent, group=group)


def _graph_errors(nodes: list[Node]) -> list[str]:
    ids = [n.id for n in nodes]
    errors = [f"id {i!r} is used twice" for i in sorted({i for i in ids if ids.count(i) > 1})]
    if "root" in ids:
        errors.append("id 'root' is reserved")
    leaves = [n for n in nodes if not n.group]
    if len(leaves) > MAX_LEAVES:
        errors.append(f"{len(leaves)} leaves: at most {MAX_LEAVES}")
    known = set(ids)
    for n in nodes:
        for d in n.depends_on:
            if d not in known:
                errors.append(f"{n.id}: depends on unknown id {d!r}")
            elif d == n.id or d == n.parent:
                errors.append(f"{n.id}: depends on itself or its own group")
    if errors:
        return errors
    try:
        _order(nodes)
    except ValueError as exc:
        errors.append(str(exc))
    return errors


def _expand(nodes: list[Node], ids: list[str]) -> set[str]:
    """Leaf ids behind `ids`: a group stands for its children."""
    out: set[str] = set()
    for i in ids:
        kids = [n.id for n in nodes if n.parent == i]
        out.update(kids or [i])
    return out


def _leaf_deps(nodes: list[Node], leaf: Node) -> set[str]:
    deps = list(leaf.depends_on)
    if leaf.parent:
        deps += next(n for n in nodes if n.id == leaf.parent).depends_on
    return _expand(nodes, deps)


def _order(nodes: list[Node]) -> list[Node]:
    """Leaves in dependency order (plan order among the ready ones); ValueError on a cycle."""
    leaves = [n for n in nodes if not n.group]
    deps = {n.id: _leaf_deps(nodes, n) for n in leaves}
    done: set[str] = set()
    out: list[Node] = []
    while len(out) < len(leaves):
        ready = [n for n in leaves if n.id not in done and deps[n.id] <= done]
        if not ready:
            stuck = [n.id for n in leaves if n.id not in done]
            raise ValueError(f"dependency cycle among {', '.join(stuck)}")
        out.append(ready[0])
        done.add(ready[0].id)
    return out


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
                                            "explore_session", "status", "phase", "reason", "plan_why", "created",
                                            "updated", "seq")}
        d["root"] = asdict(self.root)
        d["nodes"] = [asdict(n) for n in self.nodes]
        d["budget"] = self.budget.to_dict()
        return d

    @classmethod
    def from_dict(cls, d: dict) -> "Tree":
        fields = Node.__dataclass_fields__
        mk = lambda x: Node(**{k: v for k, v in x.items() if k in fields})  # noqa: E731
        t = cls(id=d["id"], goal=d["goal"], workdir=d["workdir"])
        for k in ("root_check", "force_split", "fork", "explore_session", "status", "phase", "reason", "plan_why",
                  "created", "updated", "seq"):
            if k in d:
                setattr(t, k, d[k])
        t.root = mk(d["root"])
        t.nodes = [mk(x) for x in d.get("nodes", [])]
        t.budget = TreeBudget.from_dict(d.get("budget", {}))
        return t

    def leaves(self) -> list[Node]:
        return [n for n in self.nodes if not n.group]


def trees_dir(state_dir: Path) -> Path:
    return Path(state_dir) / "trees"


def tree_file(state_dir: Path, tree_id: str) -> Path:
    return trees_dir(state_dir) / f"{tree_id}.json"


def events_file(state_dir: Path, tree_id: str) -> Path:
    return trees_dir(state_dir) / f"{tree_id}.events.jsonl"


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
    `ask(kind, question)`: block until the user approves (True) or declines; None means nobody can be asked."""
    call: Callable[[str, str, str, dict], CallResult]
    check: Callable[[str], CheckOutcome]
    snapshot: Callable[[], str | None] = lambda: None
    diff: Callable[[str, str], str] = lambda a, b: ""
    ask: Callable[[str, str], bool] | None = None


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


def leaf_prompt(tree: Tree, leaf: Node) -> str:
    done = {n.id: n for n in tree.nodes}
    deps = sorted(_leaf_deps(tree.nodes, leaf))
    lines = [
        "You are doing one step of a larger task. Do only this step.",
        f"Overall goal (for orientation): {_clip(tree.goal, 600)}",
        f"Your step: {leaf.goal}",
    ]
    if leaf.files:
        lines.append("Files for this step: " + ", ".join(leaf.files))
    dep_lines = [f"- {d}: {_clip(done[d].goal, 120)} -> changed {done[d].diff_stat or 'nothing'}"
                 for d in deps if d in done]
    if dep_lines:
        lines += ["Already done before you:", *dep_lines]
    if leaf.error_lines:
        lines += ["Your last attempt failed with:", *leaf.error_lines]
    if leaf.check:
        lines.append(f"Done means this command exits 0: {leaf.check}")
    return "\n".join(lines)


def _clip(text: str, n: int) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


PLAN_PROMPT = """A direct attempt at this task did not pass its check. Plan the rest as a small tree of steps.

Task: {goal}
{direct}
Return ONE JSON object and nothing else, matching this JSON schema:
{schema}

Rules:
- 2 to {max_leaves} leaves. Fewer is better. A leaf may have "children" (one level only).
- Each goal is self-contained: the agent doing it sees only its goal, its files, a diff summary of the steps it
  depends on and the error lines of its last failure.
- "files": the files the step may change. "depends_on": ids of steps that must finish first.
- "check": a shell command that exits 0 when the step is done (a focused test), or "" when there is none.
- Do not redo what the direct attempt already got right."""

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

Return ONE JSON object for the replacement step, with the same id {id!r}, matching this schema:
{schema}
or {{"give_up": true}} if the step cannot be done."""


# ── the run ──────────────────────────────────────────────────────────────────

class TreeRun:
    """Runs (or resumes) one tree to the end. `on_event(event_dict)` sees every event as it is written."""

    def __init__(self, tree: Tree, hooks: Hooks, state_dir: Path, on_event=None,
                 cancel_event: threading.Event | None = None) -> None:
        self.tree = tree
        self.hooks = hooks
        self.state_dir = Path(state_dir)
        self.on_event = on_event or (lambda _e: None)
        self.cancel_event = cancel_event
        self._lock = threading.Lock()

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
        self.on_event(ev)

    # flow

    def run(self) -> Tree:
        t = self.tree
        if t.status in ("done", "unverified") and t.phase == "end":
            return t
        if t.status == "failed" and t.phase == "end":  # resuming a failed tree retries what did not finish
            for n in t.nodes:
                if n.status in ("failed", "skipped"):
                    n.status = "waiting"
            t.phase = "plan" if not t.nodes else "leaves"
        t.status, t.reason = "running", ""
        for n in [t.root, *t.nodes]:
            if n.status in ("running", "needs_you"):  # a crash or cancel mid-call: that call's work is redone
                n.status = "waiting"
        self.emit("tree_start" if t.seq == 0 else "tree_resume", detail=_clip(t.goal, 160))
        try:
            if t.phase == "direct":
                self._direct()
            if t.phase == "plan":
                self._plan()
            if t.phase == "leaves":
                self._leaves()
            if t.phase == "root_check":
                self._root_check()
        except _Stop as stop:
            t.status, t.reason = stop.status, stop.reason
            for n in [t.root, *t.nodes]:
                if n.status in ("running", "needs_you"):  # stopped mid-step (cap, quota, cancel): not running any more
                    n.status = "waiting"
        self.emit("tree_end", detail=t.reason)
        return t

    def _cancelled(self) -> bool:
        return bool(self.cancel_event is not None and self.cancel_event.is_set())

    def _ask(self, node: Node, kind: str, question: str) -> bool:
        """Wait for the user ("needs you" on the node and the tree); False at once when nobody can be asked."""
        if self.hooks.ask is None:
            return False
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

    def _call(self, node: Node, role: str, mode: str, prompt: str, session: str = "") -> CallResult:
        if self._cancelled():
            raise _Stop("cancelled", "cancelled")
        if (why := self.tree.budget.stop_reason()) is not None:
            if not self._ask(node, "budget", f"{why}. Double the cap and go on?"):
                raise _Stop("stopped", why)
            self.emit("budget_raised", node, f"cap now {self.tree.budget.raise_cap()}")
        meta = {"tree_id": self.tree.id, "node_id": node.id,
                "parent_id": "" if node.id == "root" else (node.parent or "root"), "role": role}
        token = _CALL_SCOPE.set(meta)
        if session:  # "__NEW__": save this call's session; "fork:<id>": start from a copy of session <id>
            meta = dict(meta, session=session)
        try:
            t0 = time.monotonic()
            res = self.hooks.call(prompt, role, mode, dict(meta))
            if res.blocked:
                if not self._ask(node, "quota", f"{res.blocked}. Run this call anyway?"):
                    node.lane = res.lane or node.lane
                    raise _Stop("paused", res.blocked)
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

    def _run_agent(self, node: Node, prompt: str, check: str) -> bool:
        """One build call for `node`, then its check. Records the diff summary and error lines; True if it passed."""
        node.status, node.attempts = "running", node.attempts + 1
        self.emit("node_start", node, f"attempt {node.attempts}")
        before = self.hooks.snapshot()
        fork = f"fork:{self.tree.explore_session}" if self.tree.fork and self.tree.explore_session and node.id != "root" else ""
        res = self._call(node, "leaf", "build", prompt, session=fork)
        after = self.hooks.snapshot()
        if before and after:
            files, stat = diff_stat(self.hooks.diff(before, after))
            node.changed_files = sorted(set(node.changed_files) | set(files))
            node.diff_stat = stat or node.diff_stat
        if not res.ok:
            node.error_lines = error_lines(res.error or res.text)
            node.result = _clip(res.error or "the agent did not finish", 200)
            return False
        if not check:
            node.error_lines = []
            node.result = _clip(res.text.strip().splitlines()[-1] if res.text.strip() else "finished", 200)
            return True
        out = self.hooks.check(check)
        if out.passed:
            node.error_lines = []
            node.result = f"check passed: {_clip(check, 120)}"
            return True
        node.error_lines = error_lines(out.output)
        node.result = f"check failed (exit {out.exit_code}): {_clip(check, 120)}"
        return False

    def _direct(self) -> None:
        t = self.tree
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
            t.phase = "end"
            raise _Stop("done", f"root check passed: {_clip(t.root_check, 120)}")
        t.phase = "plan"

    def _plan(self) -> None:
        t = self.tree
        direct = ""
        if t.root.status == "failed":
            direct = ("The direct attempt failed with:\n" + "\n".join(t.root.error_lines[:20])
                      + (f"\nIt changed: {t.root.diff_stat}" if t.root.diff_stat else "") + "\n")
        schema = json.dumps(PLAN_SCHEMA, separators=(",", ":"))
        planner = Node(id="plan", goal="plan the tree")
        self.emit("plan_start", planner)
        res = self._call(t.root, "planner", "plan", PLAN_PROMPT.format(
            goal=t.goal, direct=direct, schema=schema, max_leaves=MAX_LEAVES), session="__NEW__" if t.fork else "")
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
        t.nodes, t.plan_why, t.phase = nodes, why, "leaves"
        self.emit("plan_end", planner, f"{len(t.leaves())} leaves" + (f": {why}" if why else "")
                  + (f"; leaves fork session {t.explore_session[:8]}" if t.fork and t.explore_session else ""))

    def _leaves(self) -> None:
        t = self.tree
        for leaf in _order(t.nodes):
            if leaf.status in ("done", "failed", "skipped"):
                continue
            bad = [d for d in _leaf_deps(t.nodes, leaf) if self._node(d).status != "done"]
            if bad:
                leaf.status = "skipped"
                leaf.result = f"skipped: {', '.join(sorted(bad))} did not finish"
                self.emit("node_end", leaf, leaf.result)
                continue
            ok = self._run_agent(leaf, leaf_prompt(t, leaf), leaf.check)
            if not ok and leaf.replans < MAX_REPLANS_PER_LEAF and self._replan(leaf):
                ok = self._run_agent(leaf, leaf_prompt(t, leaf), leaf.check)
            leaf.status = "done" if ok else "failed"
            self.emit("node_end", leaf, leaf.result)
            self._close_groups()
        failed = [n.id for n in t.leaves() if n.status != "done"]
        if failed:
            t.phase = "end"
            raise _Stop("failed", f"leaves not done: {', '.join(failed)}")
        t.phase = "root_check"

    def _close_groups(self) -> None:
        for g in self.tree.nodes:
            if not g.group or g.status in ("done", "failed", "skipped"):
                continue
            kids = [n for n in self.tree.nodes if n.parent == g.id]
            if all(k.status == "done" for k in kids):
                g.status, g.result = "done", f"{len(kids)} children done"
            elif all(k.status in ("done", "failed", "skipped") for k in kids):
                g.status, g.result = "failed", "a child did not finish"
            else:
                continue
            self.emit("node_end", g, g.result)

    def _replan(self, leaf: Node) -> bool:
        t = self.tree
        leaf.replans += 1
        self.emit("replan_start", leaf, "; ".join(leaf.error_lines[:3])[:200])
        finished = ", ".join(n.id for n in t.leaves() if n.status == "done") or "none"
        text = self._call(leaf, "planner", "plan", REPLAN_PROMPT.format(
            goal=_clip(t.goal, 600), leaf=leaf.goal, check=leaf.check or "(none)",
            errors="\n".join(leaf.error_lines), finished=finished, id=leaf.id,
            schema=json.dumps(LEAF_SCHEMA, separators=(",", ":")))).text
        objs = list(_json_objects(text))
        obj = next((o for o in objs if "goal" in o or "give_up" in o), None)
        if obj is None or obj.get("give_up") or _schema_errors(obj, LEAF_SCHEMA) or obj.get("id") != leaf.id:
            self.emit("replan_end", leaf, "no usable replacement")
            return False
        new = _node(obj, parent=leaf.parent, group=False)
        known = {n.id for n in t.nodes}
        if any(d not in known or d == leaf.id for d in new.depends_on):
            self.emit("replan_end", leaf, "replacement depends on an unknown step")
            return False
        leaf.goal, leaf.files, leaf.check = new.goal, new.files, new.check
        if new.depends_on:
            leaf.depends_on = [d for d in new.depends_on if self._node(d).status == "done"] or leaf.depends_on
        self.emit("replan_end", leaf, _clip(leaf.goal, 160))
        return True

    def _root_check(self) -> None:
        t = self.tree
        t.phase = "end"
        if not t.root_check:
            raise _Stop("unverified", "all leaves done; no project check command, so the result is unverified")
        if self._cancelled():
            t.phase = "root_check"
            raise _Stop("cancelled", "cancelled")
        out = self.hooks.check(t.root_check)
        lines = error_lines(out.output) if not out.passed else []
        self.emit("root_check", t.root, ("passed" if out.passed else f"failed (exit {out.exit_code})"))
        if out.passed:
            raise _Stop("done", f"root check passed: {_clip(t.root_check, 120)}")
        t.root.error_lines = lines
        raise _Stop("failed", f"root check failed (exit {out.exit_code}): " + (lines[-1] if lines else ""))

    def _node(self, node_id: str) -> Node:
        return next(n for n in self.tree.nodes if n.id == node_id)


class _Stop(Exception):
    def __init__(self, status: str, reason: str) -> None:
        super().__init__(reason)
        self.status, self.reason = status, reason


# ── entry points ─────────────────────────────────────────────────────────────

def new_tree(goal: str, workdir: Path, root_check: str = "", force_split: bool = False,
             max_usd: float | None = None, max_tokens: int | None = None, fork: bool = False) -> Tree:
    return Tree(id=uuid.uuid4().hex[:10], goal=goal, workdir=str(workdir), root_check=root_check or "",
                force_split=force_split, fork=fork,
                budget=TreeBudget(max_usd=DEFAULT_MAX_USD if max_usd is None else float(max_usd),
                                  max_tokens=DEFAULT_MAX_TOKENS if max_tokens is None else int(max_tokens)))


def default_planner(engine, prompt: str) -> str:
    """Plan on `agy-cheap` when `agy` is installed and healthy, else route normally."""
    if shutil.which("agy"):
        probe = getattr(engine, "probe_runtimes", None)
        if not callable(probe):
            return "agy-cheap"
        probed = probe()
        if any(r.name in ("agy-gemini", "agy-claude") and r.available and r.healthy for r in probed):
            return "agy-cheap"
        return engine.choose_agent(prompt=prompt, runtimes=probed).agent
    return engine.choose_agent(prompt=prompt).agent


def quota_floor_reason(engine, lane: str, model: str | None = None) -> str:
    """Why `lane` should not spend now: its pool is under the quota floor or used up; "" when it may (or when the
    lane has no quota, or nothing is known)."""
    try:
        from rat.lanes import quota_pool
        from rat.quota_screen import build_quota_report, fmt_duration

        pool = quota_pool(lane, model)
        if not pool:
            return ""
        q = next((x for x in build_quota_report(engine.store, engine.cfg) if x.pool == pool), None)
        if q is None or q.status not in ("low", "blocked"):
            return ""
        left = " · ".join(f"{w} {v:.0f}% left" for w, v in (("7d", q.d7_rem), ("5h", q.h5_rem)) if v is not None)
        reopen = q.d7_reset_in if (q.d7_rem is not None and q.d7_rem < q.floor) else q.h5_reset_in
        when = f", reopens in {fmt_duration(reopen)}" if reopen is not None else ""
        return f"{pool} quota is under the {q.floor}% floor ({left}{when})"
    except Exception:  # noqa: BLE001 - an unreadable quota file never blocks work
        return ""


def engine_hooks(engine, workdir: Path, planner: str | None = None, builder: str | None = None,
                 cancel_event: threading.Event | None = None, check_timeout: float | None = None,
                 ask: Callable[[str, str], bool] | None = None, quota_floor: bool = True) -> Hooks:
    """Wire a tree to a `WakeupEngine`: planner calls run in plan mode, leaves in build mode in `workdir` itself.
    After a build call the `on_turn_complete` hooks run, and a failed hook fails the call. Checks run through
    `verifier.run_check`. With `quota_floor`, a call whose lane is under the quota floor is not made (`blocked`)."""
    from rat.hooks import run_hooks
    from rat.verifier import run_check
    from rat.worktree import diff_between, snapshot_tree

    timeout = float(check_timeout or getattr(getattr(engine, "cfg", None), "default_timeout", 300.0))

    def call(prompt: str, role: str, mode: str, meta: dict) -> CallResult:
        lane = (planner or default_planner(engine, prompt)) if role == "planner" else \
            (builder or engine.choose_agent(prompt=prompt).agent)
        if quota_floor and not meta.pop("over_floor", False) and (why := quota_floor_reason(engine, lane)):
            return CallResult(text="", ok=False, blocked=why, lane=lane)
        meta.pop("over_floor", None)
        session = meta.pop("session", "")
        kw: dict = {"use_worktree": False, "mode": mode, "call_meta": meta}
        if session:
            kw["conversation_id"] = session
        if cancel_event is not None:
            kw["cancel_event"] = cancel_event
        out = engine.execute_once(lane, prompt, workdir, **kw)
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
            failed = [h for h in run_hooks("on_turn_complete", workdir, changed=changed, mode=mode,
                                           extra_env={"RAT_AGENT": lane}, cwd=workdir) if not h.passed]
            if failed:
                error = "\n".join(f"hook `{h.name}` failed (exit {h.exit_code}): {h.last_line}" for h in failed)
        return CallResult(text=out.response_text or "", ok=not error and not cancelled, cost_usd=r.cost_usd,
                          tokens=tokens, error=error, cancelled=cancelled,
                          model=str(getattr(r, "model", "") or lane), lane=lane,
                          session_id=(getattr(r, "conversation_id", None) or "") if session else "")

    def check(cmd: str) -> CheckOutcome:
        res = run_check(cmd, workdir, timeout=timeout)
        return CheckOutcome(passed=res.passed, exit_code=res.exit_code, output=getattr(res, "tail", "") or "")

    return Hooks(call=call, check=check, snapshot=lambda: snapshot_tree(workdir),
                 diff=lambda a, b: diff_between(workdir, a, b), ask=ask)


def run_tree(engine, workdir: Path, goal: str | None = None, *, resume_id: str | None = None,
             force_split: bool = False, max_usd: float | None = None, max_tokens: int | None = None,
             planner: str | None = None, builder: str | None = None, on_event=None,
             cancel_event: threading.Event | None = None, state_dir: Path | None = None,
             hooks: Hooks | None = None, ask: Callable[[str, str], bool] | None = None,
             quota_floor: bool = True, fork: bool = False) -> Tree:
    """The one code path behind `/tree` and `rat tree`: start a tree for `goal`, or resume `resume_id`. `fork` is
    the shared-cache experiment (docs/EXPERIMENTS.md): leaves start from a fork of the planner's saved session."""
    state_dir = Path(state_dir or engine.cfg.state_dir)
    if resume_id:
        tree = load_tree(state_dir, resume_id)
        if max_usd is not None:
            tree.budget.max_usd = float(max_usd)
        if max_tokens is not None:
            tree.budget.max_tokens = int(max_tokens)
        workdir = Path(tree.workdir)
    else:
        check_cmd = engine.store.get_check_cmd(workdir) or ""
        tree = new_tree(goal or "", workdir, check_cmd, force_split, max_usd, max_tokens, fork)
    hooks = hooks or engine_hooks(engine, workdir, planner=planner, builder=builder, cancel_event=cancel_event,
                                  ask=ask, quota_floor=quota_floor)
    return TreeRun(tree, hooks, state_dir, on_event=on_event, cancel_event=cancel_event).run()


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
    if kind == "root_check":
        return f"  root check {detail}"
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


def run_tree_interruptible(engine, workdir: Path, goal: str | None = None, *, on_cancel=None, **kw) -> Tree:
    """`run_tree` on a worker thread; Ctrl-C cancels the tree (it stays resumable) instead of killing the process."""
    cancel = kw.pop("cancel_event", None) or threading.Event()
    out: list[Tree] = []
    errors: list[BaseException] = []

    def work() -> None:
        try:
            out.append(run_tree(engine, workdir, goal, cancel_event=cancel, **kw))
        except BaseException as exc:  # noqa: BLE001 - re-raised on the caller's thread
            errors.append(exc)

    th = threading.Thread(target=work, daemon=True)
    th.start()
    while th.is_alive():
        try:
            th.join(timeout=0.1)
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
    """`[resume <id> | list] [--split] [--json] [--max-usd N] [--max-tokens N] <goal…>` -> options; ValueError on misuse."""
    opts: dict = {"split": False, "json": False, "max_usd": None, "max_tokens": None, "resume": None, "list": False}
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
            raise ValueError("usage: tree [--split] [--max-usd N] [--max-tokens N] <goal> | tree resume <id> | tree list")
    return opts
