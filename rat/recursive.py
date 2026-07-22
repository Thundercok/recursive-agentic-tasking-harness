"""Recursive task solving: a task is either done directly or split into sub-tasks that are solved the same way.

    solve(goal):
        decide   a planner call answers {"action": "do"} or {"action": "split", "subtasks": [...]}
        split    each sub-task goes through solve() again (depth + 1), in order; later siblings see earlier results
        do       one agent turn runs the leaf, and the verifier says whether it passed
        replan   when a sub-task fails, the planner sees the failure and may return a new split (bounded)

Limits stop runaway trees: `max_depth` (at the limit a task must be done directly), `max_nodes` (total tasks in the
tree) and `max_replans` per node. The model calls are injected (`Decider`, `Runner`), so the loop is testable without
any agent CLI; `engine_callbacks` wires them to a `WakeupEngine`.
"""
from __future__ import annotations

import concurrent.futures
import contextvars
import hashlib
import json
import re
import shutil
import subprocess
import threading
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Literal

from rat.tokens import estimate_tokens
from rat.turn_verify import verify_outcome

Status = Literal["pending", "done", "failed", "skipped"]
FailureKind = Literal[
    "",
    "execution_failed",
    "verification_rejected",
    "check_failed",
    "invalid_planner_output",
    "planner_parse_failure",
]
PlanKind = Literal[
    "",
    "valid_do",
    "valid_split",
    "valid_give_up",
    "invalid_output",
    "parse_failure",
    "budget_exhausted",
    "cancelled",
]

# decider(prompt) -> planner text.  runner(goal, context) -> (passed, text).
Decider = Callable[[str], str]
Runner = Callable[[str, str], tuple[bool, str]]


@dataclass
class Subtask:
    goal: str
    files: list[str] = field(default_factory=list)
    context: str = ""
    depends_on: list[str] = field(default_factory=list)


@dataclass
class PlanDecision:
    kind: PlanKind
    action: str = ""
    why: str = ""
    subtasks: list[Subtask] = field(default_factory=list)
    raw: dict = field(default_factory=dict)
    error: str = ""


@dataclass
class ContextMetrics:
    """Deterministic len/4 token estimates via `rat.tokens.estimate_tokens`.
    Estimates only — not provider counts, semantic relevance, or actual token savings."""
    is_estimate: bool = True
    parent_context_est_tokens: int = 0
    inherited_context_est_tokens: int = 0
    child_specific_est_tokens: int = 0
    dependency_context_est_tokens: int = 0
    estimated_overlap_tokens: int = 0
    total_child_input_est_tokens: int = 0


@dataclass
class TaskNode:
    goal: str
    depth: int = 0
    status: Status = "pending"
    result: str = ""
    children: list["TaskNode"] = field(default_factory=list)
    replans: int = 0
    why: str = ""  # the planner's one-line reason for doing or splitting this task
    replaced: bool = False  # a failed step that a replan replaced: its work was redone by new sub-tasks
    planned: int = 0  # how many sub-tasks the planner split this node into (0 = a leaf)
    files: list[str] = field(default_factory=list)  # optional file scope assigned by planner
    touched_files: list[str] = field(default_factory=list)  # real files modified/created (git snapshot diff)
    conflicts: list[str] = field(default_factory=list)  # overlapping sibling file warnings
    failure_kind: FailureKind = ""  # "", execution/verification/check or planner failure kind
    plan_kind: PlanKind = ""  # classification of the planner decision for this node
    context_metrics: ContextMetrics | None = None  # estimated token breakdown (not provider counts)
    node_id: str = ""  # unique in its tree ("n1" is the root); "" for a node that never ran
    parent_id: str = ""

    def walk(self):
        yield self
        for c in self.children:
            yield from c.walk()

    def render(self, indent: int = 0) -> str:
        mark = "replaced" if self.replaced else {"done": "ok", "failed": "FAIL", "skipped": "skip", "pending": "..."}[self.status]
        line = f"{'  ' * indent}[{mark}] {self.goal.splitlines()[0][:100]}"
        return "\n".join([line, *(c.render(indent + 1) for c in self.children)])


@dataclass
class TaskBudget:
    """Token budget for one recursive task. `cap_tokens=None` means no cap; spend is still recorded.
    `engine_callbacks` charges it: planner calls to `planned_tokens`, leaf runs to `executed_tokens`."""
    cap_tokens: int | None = None
    planned_tokens: int = 0
    executed_tokens: int = 0
    unmetered_calls: int = 0  # model calls whose usage was unknown: not free, not counted in the spend

    @property
    def spent_tokens(self) -> int:
        return self.planned_tokens + self.executed_tokens

    @property
    def remaining_tokens(self) -> int | None:
        return None if self.cap_tokens is None else max(0, self.cap_tokens - self.spent_tokens)

    @property
    def exhausted(self) -> bool:
        return self.cap_tokens is not None and self.spent_tokens >= self.cap_tokens

    @property
    def stop_reason(self) -> str | None:
        if self.cap_tokens is None:
            return None
        if self.spent_tokens >= self.cap_tokens:
            return "token budget used up"
        if self.unmetered_calls > 0:
            return "token budget unknown"
        return None

    @property
    def can_continue(self) -> bool:
        return self.stop_reason is None

    def _charge(self, tokens: int | None, unmetered: int) -> int:
        """Record a call's usage; returns the tokens to add. Unknown usage (None) counts as one unmetered call."""
        n = max(0, int(unmetered or 0))
        if tokens is None and n == 0:
            n = 1
        self.unmetered_calls += n
        return max(0, int(tokens or 0))

    def charge_plan(self, tokens: int | None, unmetered: int = 0) -> None:
        self.planned_tokens += self._charge(tokens, unmetered)

    def charge_exec(self, tokens: int | None, unmetered: int = 0) -> None:
        self.executed_tokens += self._charge(tokens, unmetered)


@dataclass
class Limits:
    max_depth: int = 3
    max_nodes: int = 15
    max_replans: int = 1
    max_children: int = 6
    max_replan_children: int = 2  # a replan fixes one failed step; it is not a fresh plan
    max_parallel: int = 1  # opt-in >1 to run independent ready DAG subtasks concurrently in a wave


DECIDE_PROMPT = """You are the planner of a recursive task solver. Decide how to handle this task.

Task: {goal}
{ctx}
Depth {depth} of {max_depth}.{force}

Prefer "do" when the task fits in one focused edit or check. Split only into 2-{max_children} independent, non-overlapping sub-tasks with disjoint files when possible.

Answer with ONE JSON object and nothing else:
  {{"action": "do", "why": "..."}}
  {{"action": "split", "why": "...", "subtasks": [{{"goal": "...", "files": ["path"], "context": "minimal facts"}}]}}
"why" is one short sentence. Omit "files"/"context" if unknown."""

REPLAN_PROMPT = """A sub-task of this task failed.

Task: {goal}
Done so far:
{done}
Failed sub-task: {failed}
Failure: {failure}
Still queued (these run after your new sub-tasks; do not repeat them):
{pending}

Answer with ONE JSON object: {{"action": "split", "subtasks": [...]}} with new sub-tasks that replace the failed one
(do not repeat the finished or queued ones), or {{"action": "give_up"}}.
Use the fewest sub-tasks, at most {max_new}: usually one retry of the failed step, made smaller or different. Do not re-split work that already succeeded."""


def classify_decision(
    text: str,
    limits: Limits | None = None,
    *,
    goal: str = "",
    allow_give_up: bool = True,
) -> PlanDecision:
    """Classify the first valid planner decision object without defaulting malformed output to 'do'."""
    raw_text = (text or "").strip()
    if not raw_text:
        return PlanDecision(kind="parse_failure", error="empty planner output")
    dec = json.JSONDecoder()
    saw_json_dict = False
    last_action = None
    for m in re.finditer(r"\{", raw_text):
        try:
            d, _ = dec.raw_decode(raw_text, m.start())
        except ValueError:
            continue
        if not isinstance(d, dict):
            continue
        saw_json_dict = True
        action = d.get("action")
        last_action = action
        why = str(d.get("why") or "").strip()[:200]
        if action == "do":
            return PlanDecision(kind="valid_do", action="do", why=why, raw=d)
        if action == "give_up":
            if allow_give_up:
                return PlanDecision(kind="valid_give_up", action="give_up", why=why, raw=d)
            return PlanDecision(
                kind="invalid_output", action="give_up", why=why, raw=d,
                error="planner returned give_up during initial planning",
            )
        if action == "split":
            subs = _subtasks(d, limits or Limits())
            if goal:
                goal_l = goal.strip().lower()
                subs = [s for s in subs if s.goal.lower() != goal_l]
            if not subs:
                return PlanDecision(
                    kind="invalid_output", action="split", why=why, raw=d,
                    error="split produced no usable sub-tasks",
                )
            return PlanDecision(kind="valid_split", action="split", why=why, subtasks=subs, raw=d)
    if saw_json_dict:
        return PlanDecision(
            kind="invalid_output",
            error=f"invalid or missing action: {last_action!r}",
        )
    return PlanDecision(kind="parse_failure", error="no valid JSON decision object found")


def parse_decision(text: str) -> dict:
    """First valid decision JSON object in the planner's text, or {} on parse failure / invalid output."""
    pd = classify_decision(text)
    if pd.kind in ("valid_do", "valid_split", "valid_give_up"):
        return pd.raw
    return {}


def _has_decision(text: str) -> bool:
    return bool(re.search(r'"action"\s*:\s*"(do|split|give_up)"', text or ""))


def _norm_files(raw) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        path = str(item).strip().replace("\\", "/")
        if path.startswith("./"):
            path = path[2:]
        if path and path not in seen:
            seen.add(path)
            out.append(path)
    return out


def _subtasks(d: dict, limits: Limits) -> list[Subtask]:
    raw = d.get("subtasks") if d.get("action") == "split" else None
    if not isinstance(raw, list):
        return []
    out: list[Subtask] = []
    seen_goals: set[str] = set()
    for item in raw:
        if isinstance(item, dict):
            goal = str(item.get("goal") or item.get("task") or "").strip()
            files = _norm_files(item.get("files"))
            ctx = str(item.get("context") or "").strip()
            raw_deps = item.get("depends_on")
            deps = [str(x).strip() for x in raw_deps if str(x).strip()] if isinstance(raw_deps, list) else []
        else:
            goal = str(item).strip()
            files = []
            ctx = ""
            deps = []
        key = goal.lower()
        if not goal or key in seen_goals:
            continue
        seen_goals.add(key)
        out.append(Subtask(goal=goal, files=files, context=ctx, depends_on=deps))
    return out[: limits.max_children]


_CONSTRAINT_RE = re.compile(
    r"^(?:[-*•]\s+|\d+[.)]\s+)?"
    r"(?:constraint|rule|invariant|important|note|warning|convention|must\b|never\b|always\b|do\s+not\b|don't\b|avoid\b|keep\b)",
    re.IGNORECASE,
)


def _is_constraint_line(line: str) -> bool:
    return bool(_CONSTRAINT_RE.match(line.strip()))


def _git_snapshot(workdir: Path | None) -> dict[str, str]:
    """Return {rel_path: content_sha1} for dirty and untracked files in a git repo."""
    if workdir is None:
        return {}
    try:
        proc = subprocess.run(
            ["git", "status", "--porcelain", "-uall"],
            cwd=str(workdir),
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return {}
    if proc.returncode != 0:
        return {}
    snap: dict[str, str] = {}
    for line in proc.stdout.splitlines():
        if len(line) < 4:
            continue
        rel = line[3:].strip()
        if " -> " in rel:
            rel = rel.split(" -> ", 1)[1].strip()
        rel = rel.replace("\\", "/")
        if rel.startswith("./"):
            rel = rel[2:]
        full = workdir / rel
        if full.is_file():
            try:
                snap[rel] = hashlib.sha1(full.read_bytes()).hexdigest()
            except OSError:
                snap[rel] = "unreadable"
        else:
            snap[rel] = "deleted"
    return snap


def _diff_snapshots(before: dict[str, str], after: dict[str, str]) -> list[str]:
    changed = [p for p, h in after.items() if before.get(p) != h]
    deleted_back = [p for p in before if p not in after]
    return sorted(set(changed + deleted_back))


def _select_relevant_siblings(done_children: list[TaskNode], subtask: Subtask | None, limit: int = 2) -> list[TaskNode]:
    """Pick up to `limit` finished siblings: explicit depends_on first, then file overlap, then most recent."""
    if not done_children or limit <= 0:
        return []
    picked: list[TaskNode] = []
    seen: set[int] = set()

    def _add(node: TaskNode) -> None:
        if id(node) not in seen and len(picked) < limit:
            seen.add(id(node))
            picked.append(node)

    deps = [d.lower() for d in (subtask.depends_on if subtask else [])]
    if deps:
        for c in done_children:
            goal_l = c.goal.lower()
            if any(d == goal_l or d in goal_l for d in deps):
                _add(c)
    sub_files = set(subtask.files if subtask else [])
    if sub_files:
        for c in done_children:
            c_files = set(c.touched_files or c.files)
            if sub_files & c_files:
                _add(c)
    for c in reversed(done_children):
        _add(c)
    # preserve execution order for readability
    order = {id(c): i for i, c in enumerate(done_children)}
    picked.sort(key=lambda c: order[id(c)])
    return picked


def detect_sibling_conflicts(subtasks: list[Subtask]) -> list[str]:
    """Return human-readable conflict warnings when sibling subtasks target the same file."""
    owners: dict[str, str] = {}
    warnings: list[str] = []
    for st in subtasks:
        for f in st.files:
            prev = owners.get(f)
            if prev is not None and prev != st.goal:
                warnings.append(f"{f}: shared by '{prev[:40]}' and '{st.goal[:40]}'")
            else:
                owners[f] = st.goal
    return warnings


def validate_subtask_dag(subtasks: list[Subtask], done_goals: set[str] | None = None) -> str | None:
    """Validate `depends_on` references and check for cycles. Returns an error message or None."""
    known_done = {g.strip().lower() for g in (done_goals or set())}
    by_key = {s.goal.strip().lower(): s for s in subtasks}
    for key, sub in by_key.items():
        for dep in sub.depends_on:
            dk = dep.strip().lower()
            if not dk:
                continue
            if dk == key:
                return f"dependency cycle: '{sub.goal[:60]}' depends on itself"
            if dk not in by_key and dk not in known_done:
                return f"unknown dependency '{dep[:60]}' in '{sub.goal[:60]}'"
    state: dict[str, int] = {}  # 0=unvisited, 1=visiting, 2=done

    def _visit(key: str) -> str | None:
        state[key] = 1
        for dep in by_key[key].depends_on:
            dk = dep.strip().lower()
            if dk not in by_key:
                continue
            st = state.get(dk, 0)
            if st == 1:
                return f"dependency cycle involving '{by_key[key].goal[:60]}' and '{by_key[dk].goal[:60]}'"
            if st == 0:
                err = _visit(dk)
                if err:
                    return err
        state[key] = 2
        return None

    for key in by_key:
        if state.get(key, 0) == 0:
            err = _visit(key)
            if err:
                return err
    return None


def _rebind_deps(pending: list[Subtask], failed_goal: str, replacements: list[Subtask]) -> list[Subtask]:
    """Rewrite remaining subtasks that depended on a replaced task to depend on its replacements."""
    fkey = failed_goal.strip().lower()
    rep_goals = [r.goal for r in replacements]
    out: list[Subtask] = []
    for sub in pending:
        if any(d.strip().lower() == fkey for d in sub.depends_on):
            new_deps: list[str] = []
            seen: set[str] = set()
            for d in sub.depends_on:
                for g in (rep_goals if d.strip().lower() == fkey else [d]):
                    gk = g.strip().lower()
                    if gk not in seen:
                        seen.add(gk)
                        new_deps.append(g)
            out.append(Subtask(goal=sub.goal, files=list(sub.files), context=sub.context, depends_on=new_deps))
        else:
            out.append(sub)
    return out


def _pick_ready_wave(
    queue: list[Subtask],
    done_goals: set[str],
    max_parallel: int,
    has_workdir: bool,
) -> list[int]:
    """Return indices into `queue` of ready subtasks safe to run in one parallel wave."""
    ready = [
        i for i, s in enumerate(queue)
        if all(d.strip().lower() in done_goals for d in s.depends_on if d.strip())
    ]
    if not ready:
        return []
    if max_parallel <= 1 or len(ready) == 1:
        return [ready[0]]
    wave: list[int] = [ready[0]]
    first = queue[ready[0]]
    # On a real workdir, require explicit non-empty disjoint file scopes before parallelizing.
    if has_workdir and not first.files:
        return wave
    used_files = set(first.files)
    for idx in ready[1:]:
        if len(wave) >= max_parallel:
            break
        cand = queue[idx]
        if has_workdir and not cand.files:
            continue
        if cand.files and (used_files & set(cand.files)):
            continue
        wave.append(idx)
        used_files.update(cand.files)
    return wave


_CALL_SCOPE: contextvars.ContextVar[dict[str, str]] = contextvars.ContextVar("rat_tree_call", default={})


def call_scope() -> dict[str, str]:
    """tree_id, node_id, parent_id and role (planner | leaf) of the /tree model call being made now; {} outside one.

    The solver sets it around each `decide` and `run` call, in the thread that makes the call, so the engine
    callbacks can log which node of which tree a call belongs to without changing the Decider/Runner signatures."""
    return dict(_CALL_SCOPE.get())


class RecursiveSolver:
    def __init__(self, decide: Decider, run: Runner, limits: Limits | None = None, on_event=None,
                 budget: TaskBudget | None = None, workdir: Path | None = None,
                 cancel_event: threading.Event | None = None) -> None:
        self.decide = decide
        self.run = run
        self.limits = limits or Limits()
        self.on_event = on_event or (lambda *_: None)
        self.budget = budget
        self.workdir = workdir
        self.cancel_event = cancel_event
        self.nodes = 0
        self.tree_id = uuid.uuid4().hex[:12]
        self._lock = threading.Lock()

    @contextmanager
    def _scope(self, node: TaskNode, role: str):
        token = _CALL_SCOPE.set({"tree_id": self.tree_id, "node_id": node.node_id, "parent_id": node.parent_id,
                                 "role": role})
        try:
            yield
        finally:
            _CALL_SCOPE.reset(token)

    def _emit(self, kind: str, node: TaskNode) -> None:
        with self._lock:
            self.on_event(kind, node)

    def _cancelled(self) -> bool:
        return bool(self.cancel_event is not None and self.cancel_event.is_set())

    def _budget_stop(self) -> str | None:
        return None if self.budget is None else self.budget.stop_reason

    def solve(self, goal: str, context: str = "", depth: int = 0, files: list[str] | None = None,
              context_metrics: ContextMetrics | None = None, parent_id: str = "") -> TaskNode:
        node = TaskNode(
            goal=goal,
            depth=depth,
            files=list(files or []),
            context_metrics=context_metrics,
            parent_id=parent_id,
        )
        if self._cancelled():
            node.plan_kind = "cancelled"
            node.status = "skipped"
            node.result = "cancelled"
            return node
        with self._lock:
            if self.nodes >= self.limits.max_nodes:
                node.status = "skipped"
                node.result = "node budget used up"
                return node
            if (reason := self._budget_stop()) is not None:
                node.plan_kind = "budget_exhausted"
                node.status = "skipped"
                node.result = reason
                return node
            self.nodes += 1
            node.node_id = f"n{self.nodes}"
        self._emit("task", node)

        if depth >= self.limits.max_depth:
            node.why = f"depth limit {self.limits.max_depth} reached: must be done directly"
            subtasks = []
        else:
            subtasks = self._plan(node, context)
            if self._cancelled():
                node.plan_kind = "cancelled"
                node.status = "skipped"
                node.result = "cancelled"
                self.on_event("done", node)
                return node
            if (reason := self._budget_stop()) is not None:
                node.plan_kind = "budget_exhausted"
                node.status = "skipped"
                node.result = reason
                self.on_event("done", node)
                return node
            if node.plan_kind in ("invalid_output", "parse_failure"):
                node.status = "failed"
                node.failure_kind = (
                    "invalid_planner_output"
                    if node.plan_kind == "invalid_output"
                    else "planner_parse_failure"
                )
                node.result = node.why
                self.on_event("done", node)
                return node
        if not subtasks:
            self._do(node, context)
        else:
            node.planned = len(subtasks)
            self.on_event("split", node)
            self._split(node, subtasks, context)
        self.on_event("done", node)
        return node

    def _low_token_budget(self) -> bool:
        return (
            self.budget is not None
            and self.budget.cap_tokens is not None
            and self.budget.remaining_tokens is not None
            and self.budget.remaining_tokens <= self.budget.cap_tokens * 0.2
        )

    def _plan(self, node: TaskNode, context: str) -> list[Subtask]:
        if self._cancelled():
            node.plan_kind = "cancelled"
            return []
        if self._budget_stop() is not None:
            node.plan_kind = "budget_exhausted"
            return []
        low_budget = self._low_token_budget()
        force = ""
        if self.nodes >= self.limits.max_nodes - 1:
            force = " The task budget is almost spent: answer do."
        elif low_budget:
            force = " Less than 20% of the token budget remains: answer do."
        prompt = DECIDE_PROMPT.format(
            goal=node.goal, ctx=f"Context:\n{context}\n" if context else "", depth=node.depth,
            max_depth=self.limits.max_depth, force=force, max_children=self.limits.max_children,
        )
        with self._scope(node, "planner"):
            text = self.decide(prompt)
        if self._cancelled():
            node.plan_kind = "cancelled"
            return []
        if self._budget_stop() is not None:
            node.plan_kind = "budget_exhausted"
            return []
        pd = classify_decision(text, self.limits, goal=node.goal, allow_give_up=False)
        node.plan_kind = pd.kind
        node.why = pd.why or pd.error
        if pd.kind == "valid_split" and low_budget:
            node.why = "low token budget (<=20% remaining): split refused, defaulted to do"
            return []
        if pd.kind == "valid_split":
            return pd.subtasks
        return []

    def _do(self, node: TaskNode, context: str) -> None:
        if self._cancelled():
            node.status = "skipped"
            node.result = "cancelled"
            return
        if (reason := self._budget_stop()) is not None:
            node.status = "skipped"
            node.result = reason
            return
        before = _git_snapshot(self.workdir)
        with self._scope(node, "leaf"):
            res = self.run(node.goal, context)
        ok, text = res
        after = _git_snapshot(self.workdir)
        if self.workdir is not None:
            node.touched_files = _diff_snapshots(before, after)
        if not ok and self._cancelled():
            node.status = "skipped"
            node.failure_kind = ""
            node.result = text if (text and "cancelled" in text.lower()) else "cancelled"
            return
        node.status = "done" if ok else "failed"
        node.failure_kind = "" if ok else getattr(res, "failure_kind", "")
        node.result = text

    def _skip_remaining(self, node: TaskNode, queue: list[Subtask], reason: str) -> None:
        """Keep unattempted queued siblings visible on `node.children` as skipped, never failed."""
        for sub in queue:
            skipped = TaskNode(
                goal=sub.goal,
                depth=node.depth + 1,
                status="skipped",
                result=reason,
                files=list(sub.files),
            )
            node.children.append(skipped)
            self.on_event("done", skipped)
        queue.clear()

    def _split(self, node: TaskNode, subtasks: list[Subtask], context: str) -> None:
        queue = list(subtasks)
        done_goals: set[str] = set()
        dag_err = validate_subtask_dag(queue, done_goals)
        if dag_err is not None:
            node.status = "failed"
            node.failure_kind = "invalid_planner_output"
            node.result = dag_err
            self._skip_remaining(node, queue, f"skipped: {dag_err}")
            return
        conflicts = detect_sibling_conflicts(queue)
        if conflicts:
            node.conflicts.extend(conflicts)
            self.on_event("conflict", node)
        prior_touched: dict[str, str] = {}
        while queue:
            if self._cancelled():
                node.status = "skipped"
                node.result = "cancelled"
                self._skip_remaining(node, queue, "skipped: cancelled")
                return
            wave_idxs = _pick_ready_wave(queue, done_goals, self.limits.max_parallel, self.workdir is not None)
            if not wave_idxs:
                dag_err = validate_subtask_dag(queue, done_goals) or "no runnable sub-task (unsatisfied dependencies)"
                node.status = "failed"
                node.failure_kind = "invalid_planner_output"
                node.result = dag_err
                self._skip_remaining(node, queue, f"skipped: {dag_err}")
                return
            wave = [queue[i] for i in wave_idxs]
            for idx in sorted(wave_idxs, reverse=True):
                queue.pop(idx)
            prepared = [(sub, *self._build_child_context(node, context, sub)) for sub in wave]
            if len(prepared) == 1:
                sub, child_ctx, child_metrics = prepared[0]
                children = [
                    self.solve(sub.goal, child_ctx, node.depth + 1, files=sub.files, context_metrics=child_metrics,
                               parent_id=node.node_id)
                ]
            else:
                with concurrent.futures.ThreadPoolExecutor(max_workers=len(prepared)) as pool:
                    futs = [
                        pool.submit(
                            self.solve,
                            sub.goal,
                            child_ctx,
                            node.depth + 1,
                            sub.files,
                            child_metrics,
                            node.node_id,
                        )
                        for sub, child_ctx, child_metrics in prepared
                    ]
                    children = [f.result() for f in futs]

            # Record the whole wave first: a sibling that succeeded next to a failed one stays done, so the
            # replan never re-runs it and steps that depend on it can still run.
            for child in children:
                node.children.append(child)
                if child.touched_files:
                    new_real_conflicts: list[str] = []
                    for f in child.touched_files:
                        if f not in node.touched_files:
                            node.touched_files.append(f)
                        prev = prior_touched.get(f)
                        if prev is not None and prev != child.goal:
                            msg = f"{f}: actually edited by '{prev[:40]}' and '{child.goal[:40]}'"
                            if msg not in node.conflicts:
                                node.conflicts.append(msg)
                                new_real_conflicts.append(msg)
                        else:
                            prior_touched[f] = child.goal
                    if new_real_conflicts:
                        self._emit("conflict", node)
                if child.status == "done":
                    done_goals.add(child.goal.strip().lower())
            for child in children:
                if child.status == "done":
                    continue
                if self._cancelled():
                    node.status = "skipped"
                    node.result = "cancelled"
                    self._skip_remaining(node, queue, "skipped: cancelled")
                    return
                # a failed or skipped child: replan the rest once or twice, else the parent fails
                stop = self._budget_stop()
                if node.replans >= self.limits.max_replans or child.status == "skipped" or stop is not None:
                    node.status = "failed"
                    detail = child.result[:300]
                    if stop is not None and stop not in detail:
                        detail = f"{detail}; {stop}" if detail else stop
                    node.result = f"sub-task failed: {child.goal[:80]}: {detail}"
                    if stop is not None:
                        skip_reason = f"skipped: {stop}"
                    elif child.status == "skipped":
                        if child.result:
                            skip_reason = child.result if child.result.startswith("skipped: ") else f"skipped: {child.result}"
                        else:
                            skip_reason = "skipped: earlier sibling skipped"
                    else:
                        skip_reason = f"skipped: replan allowance exhausted after failure of '{child.goal[:80]}'"
                    self._skip_remaining(node, queue, skip_reason)
                    return
                node.replans += 1
                child.replaced = True  # provisional: undone below if the replan gives nothing
                self._emit("replan", node)
                fix = self._replan(node, child, queue)
                if self._cancelled():
                    child.replaced = False
                    node.status = "skipped"
                    node.result = "cancelled"
                    self._skip_remaining(node, queue, "skipped: cancelled")
                    return
                if not fix:
                    child.replaced = False
                    node.status = "failed"
                    stop = self._budget_stop()
                    if stop is not None:
                        node.result = f"sub-task failed, no recovery: {child.goal[:80]} ({stop})"
                        skip_reason = f"skipped: {stop}"
                    else:
                        node.result = f"sub-task failed, no recovery: {child.goal[:80]}"
                        skip_reason = f"skipped: no recovery after failure of '{child.goal[:80]}'"
                    self._skip_remaining(node, queue, skip_reason)
                    return
                queue = fix + _rebind_deps(queue, child.goal, fix)  # replace failed step and rebind dependents
                dag_err = validate_subtask_dag(queue, done_goals)
                if dag_err is not None:
                    node.status = "failed"
                    node.failure_kind = "invalid_planner_output"
                    node.result = dag_err
                    self._skip_remaining(node, queue, f"skipped: {dag_err}")
                    return
                new_conflicts = detect_sibling_conflicts(queue)
                if new_conflicts:
                    node.conflicts.extend(c for c in new_conflicts if c not in node.conflicts)
                    self._emit("conflict", node)
        node.status = "done"
        node.result = "\n".join(f"- {c.goal[:80]}: {c.result[:300]}" for c in node.children if c.status == "done")

    def _replan(self, node: TaskNode, failed: TaskNode, pending: list[Subtask]) -> list[Subtask]:
        if self._cancelled() or self._budget_stop() is not None:
            return []
        done = "\n".join(f"- {c.goal[:100]}" for c in node.children if c.status == "done") or "(nothing)"
        queued = "\n".join(f"- {s.goal[:100]}" for s in pending) or "(nothing)"
        # each new sub-task costs at least one node: never plan more than the budget can still run
        max_new = max(1, min(self.limits.max_replan_children, self.limits.max_nodes - self.nodes))
        with self._scope(node, "planner"):
            text = self.decide(REPLAN_PROMPT.format(
                goal=node.goal, done=done, failed=failed.goal, failure=failed.result[:600], pending=queued,
                max_new=max_new))
        if self._cancelled() or self._budget_stop() is not None:
            return []
        pd = classify_decision(text, self.limits, allow_give_up=True)
        if pd.kind != "valid_split":
            return []
        return pd.subtasks[:max_new]

    @staticmethod
    def _build_child_context(
        node: TaskNode,
        context: str,
        subtask: Subtask | None = None,
    ) -> tuple[str, ContextMetrics]:
        parts: list[str] = []
        inherited_parts: list[str] = []
        child_parts: list[str] = []
        dep_parts: list[str] = []

        sub_files = subtask.files if subtask else []
        sub_ctx = subtask.context if subtask else ""
        if sub_ctx:
            chunk = sub_ctx[:1200]
            parts.append(chunk)
            child_parts.append(chunk)
        elif context:
            if sub_files:
                lines = context.splitlines()
                has_file_match = any(any(f in ln for f in sub_files) for ln in lines)
                if has_file_match:
                    matched = [
                        ln for ln in lines
                        if any(f in ln for f in sub_files) or _is_constraint_line(ln)
                    ]
                    sliced = "\n".join(matched)
                else:
                    sliced = context
                chunk = sliced[:1200]
            else:
                chunk = context[:1200]
            parts.append(chunk)
            inherited_parts.append(chunk)

        parent_line = f"Parent task: {node.goal}"
        parts.append(parent_line)
        inherited_parts.append(parent_line)

        if sub_files:
            scoped_line = "Scoped files: " + ", ".join(sub_files)
            parts.append(scoped_line)
            child_parts.append(scoped_line)

        done_children = [c for c in node.children if c.status == "done"]
        if sub_files and done_children:
            prior_files = {f for c in done_children for f in (c.touched_files or c.files)}
            overlap = [f for f in sub_files if f in prior_files]
            if overlap:
                note = (
                    "Conflict note: earlier sibling also touched "
                    + ", ".join(overlap)
                    + "; inspect current state before editing."
                )
                parts.append(note)
                dep_parts.append(note)

        for c in _select_relevant_siblings(done_children, subtask, limit=2):
            sib_line = f"Finished sibling: {c.goal[:100]} -> {c.result[:200]}"
            parts.append(sib_line)
            dep_parts.append(sib_line)

        final_ctx = "\n".join(parts)[-1600:]
        parent_lines = {ln.strip() for ln in context.splitlines() if ln.strip()}
        overlap_lines = [
            ln for ln in final_ctx.splitlines()
            if ln.strip() and ln.strip() in parent_lines
        ]
        metrics = ContextMetrics(
            is_estimate=True,
            parent_context_est_tokens=estimate_tokens(context),
            inherited_context_est_tokens=estimate_tokens("\n".join(inherited_parts)),
            child_specific_est_tokens=estimate_tokens("\n".join(child_parts)),
            dependency_context_est_tokens=estimate_tokens("\n".join(dep_parts)),
            estimated_overlap_tokens=estimate_tokens("\n".join(overlap_lines)),
            total_child_input_est_tokens=estimate_tokens(final_ctx),
        )
        return final_ctx, metrics

    @staticmethod
    def _child_context(node: TaskNode, context: str, subtask: Subtask | None = None) -> str:
        text, _ = RecursiveSolver._build_child_context(node, context, subtask)
        return text


def _default_planner(engine, prompt: str) -> str:
    """Default `/tree` planning to `agy-cheap` when `agy` is installed and healthy, else route normally."""
    if shutil.which("agy"):
        probe = getattr(engine, "probe_runtimes", None)
        if not callable(probe):
            return "agy-cheap"
        probed = probe()
        if any(r.name in ("agy-gemini", "agy-claude") and r.available and r.healthy for r in probed):
            return "agy-cheap"
        return engine.choose_agent(prompt=prompt, runtimes=probed).agent
    return engine.choose_agent(prompt=prompt).agent


def _outcome_usage(out) -> tuple[int | None, int]:
    """(tokens summed over the call's model calls, calls with unknown usage). Adapters without `total_tokens`
    fall back to `tokens`."""
    r = out.result
    tokens = getattr(r, "total_tokens", None)
    if tokens is None:
        tokens = getattr(r, "tokens", None)
    return tokens, int(getattr(r, "unmetered_calls", 0) or 0)


class _RunOutcome(tuple):
    """(ok, text) tuple that also carries `failure_kind` so TaskNode distinguishes failure causes."""
    failure_kind: FailureKind

    def __new__(cls, ok: bool, text: str, failure_kind: FailureKind = ""):
        obj = super().__new__(cls, (ok, text))
        obj.failure_kind = failure_kind
        return obj


def _classify_outcome(out) -> tuple[bool, FailureKind, str]:
    """Return (ok, failure_kind, reason) for a TurnOutcome."""
    if getattr(out.result, "cancelled", False):
        return False, "", "cancelled"
    exit_code = out.result.exit_code
    if exit_code != 0:
        return False, "execution_failed", f"execution failed (exit {exit_code})"
    check = out.check
    if check is not None and not check.passed:
        summary = getattr(out.verdict, "summary", "")
        if not summary:
            how = "timed out" if getattr(check, "timed_out", False) else f"exit {check.exit_code}"
            summary = f"project check failed ({how}): {check.cmd}"
        return False, "check_failed", summary
    if out.verdict.status == "rejected":
        claims = getattr(out.verdict, "unsupported_claims", ()) or ()
        hook_msg = next((c for c in claims if str(c).startswith("hook ")), "")
        summary = hook_msg or getattr(out.verdict, "summary", "") or "verification rejected"
        return False, "verification_rejected", summary
    return True, "", ""


def engine_callbacks(engine, workdir: Path, planner: str | None = None, builder: str | None = None,
                     budget: TaskBudget | None = None,
                     cancel_event: threading.Event | None = None) -> tuple[Decider, Runner]:
    """Wire the solver to a `WakeupEngine`: the planner answers in plan mode (defaulting to `agy-cheap` when
    available and healthy), leaves run in build mode and go through `verify_outcome` (project check + hooks) once.
    Leaves share `workdir` (no per-task worktree) so a later sub-task builds on what an earlier one wrote. With
    `budget`, each call's tokens are charged to it; pass the same object to `RecursiveSolver` so it stops when the
    budget is spent. With `cancel_event`, cancellation is forwarded to `execute_once` and stops new calls."""

    def decide(prompt: str) -> str:
        if cancel_event is not None and cancel_event.is_set():
            return ""
        lane = planner or _default_planner(engine, prompt)
        kw: dict = {"use_worktree": False, "mode": "plan", "call_meta": call_scope() or {"role": "planner"}}
        if cancel_event is not None:
            kw["cancel_event"] = cancel_event
        out = engine.execute_once(lane, prompt, workdir, **kw)
        if budget is not None:
            budget.charge_plan(*_outcome_usage(out))
        return out.response_text

    def run(goal: str, context: str) -> tuple[bool, str]:
        if cancel_event is not None and cancel_event.is_set():
            return _RunOutcome(False, "cancelled", "")
        prompt = f"{context}\n\nYour task: {goal}" if context else goal
        lane = builder or engine.choose_agent(prompt=prompt).agent
        kw: dict = {"use_worktree": False, "mode": "build", "call_meta": call_scope() or {"role": "leaf"}}
        if cancel_event is not None:
            kw["cancel_event"] = cancel_event
        out = engine.execute_once(lane, prompt, workdir, **kw)
        cancelled = bool(cancel_event is not None and cancel_event.is_set()) or bool(getattr(out.result, "cancelled", False))
        store = getattr(engine, "store", None)
        if store is not None:
            timeout = float(getattr(getattr(engine, "cfg", None), "default_timeout", 300.0))
            out = verify_outcome(
                store, workdir, out, lane, "build", snapshot_before=None,
                cancelled=cancelled, timeout=timeout,
            )
        if budget is not None:
            budget.charge_exec(*_outcome_usage(out))
        ok, failure_kind, reason = _classify_outcome(out)
        text = out.response_text.strip()
        if not ok and reason and reason not in text:
            text = f"{reason}\n{text}" if text else reason
        return _RunOutcome(ok, text, failure_kind)

    return decide, run


def task_event_bridge(
    event_queue,
    session_key: str,
    also_call: Callable[[str, TaskNode], None] | None = None,
    *,
    quiet: bool = False,
):
    """Return an `on_event(kind, node)` callback that publishes `TaskEvent`s to `event_queue`."""
    from rat.runtime import TaskEvent

    def _emit(kind: str, node: TaskNode) -> None:
        detail = ""
        if kind == "split":
            detail = f"split into {node.planned}"
        elif kind == "replan":
            detail = f"replan #{node.replans}"
        elif kind == "conflict" and node.conflicts:
            detail = node.conflicts[-1][:120]
        elif kind == "done":
            detail = node.failure_kind or (node.result.splitlines()[0][:120] if node.result else "")
        event_queue.put(TaskEvent(
            session_key=session_key,
            event_kind=kind,
            goal=node.goal.splitlines()[0][:100],
            depth=node.depth,
            status=node.status,
            detail=detail,
            planned=node.planned,
            replaced=node.replaced,
            failure_kind=node.failure_kind,
            plan_kind=node.plan_kind,
            quiet=quiet,
        ))
        if also_call is not None:
            also_call(kind, node)

    return _emit
