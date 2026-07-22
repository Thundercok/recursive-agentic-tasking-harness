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

import json
import re
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Literal

Status = Literal["pending", "done", "failed", "skipped"]

# decider(prompt) -> planner text.  runner(goal, context) -> (passed, text).
Decider = Callable[[str], str]
Runner = Callable[[str, str], tuple[bool, str]]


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
    planned_calls: int = 0
    executed_calls: int = 0

    @property
    def spent_tokens(self) -> int:
        return self.planned_tokens + self.executed_tokens

    @property
    def remaining_tokens(self) -> int | None:
        return None if self.cap_tokens is None else max(0, self.cap_tokens - self.spent_tokens)

    @property
    def exhausted(self) -> bool:
        return self.cap_tokens is not None and self.spent_tokens >= self.cap_tokens

    def _charge(self, tokens: int | None, unmetered: int) -> int:
        """Record a call's usage; returns the tokens to add. Unknown usage (None) counts as one unmetered call."""
        n = max(0, int(unmetered or 0))
        if tokens is None and n == 0:
            n = 1
        self.unmetered_calls += n
        return max(0, int(tokens or 0))

    def charge_plan(self, tokens: int | None, unmetered: int = 0) -> None:
        self.planned_calls += 1
        self.planned_tokens += self._charge(tokens, unmetered)

    def charge_exec(self, tokens: int | None, unmetered: int = 0) -> None:
        self.executed_calls += 1
        self.executed_tokens += self._charge(tokens, unmetered)


@dataclass
class Limits:
    max_depth: int = 3
    max_nodes: int = 15
    max_replans: int = 1
    max_children: int = 6
    max_replan_children: int = 2  # a replan fixes one failed step; it is not a fresh plan


DECIDE_PROMPT = """You are the planner of a recursive task solver. Decide how to handle this task.

Task: {goal}
{ctx}
Depth {depth} of {max_depth}.{force}

Answer with ONE JSON object and nothing else:
  {{"action": "do", "why": "..."}}                                  the task is small enough for one agent turn
  {{"action": "split", "why": "...", "subtasks": ["...", "..."]}}   independent, ordered sub-tasks (2-{max_children}); each is solved the same way
"why" is one short sentence saying why you chose that. Split only when the parts are clearly simpler than the whole."""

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


def parse_decision(text: str) -> dict:
    """First JSON object in the planner's text; anything unparseable means "do" (the safe, non-recursive choice)."""
    text = text or ""
    dec = json.JSONDecoder()
    for m in re.finditer(r"\{", text):
        try:
            d, _ = dec.raw_decode(text, m.start())
        except ValueError:
            continue
        if isinstance(d, dict) and d.get("action") in ("do", "split", "give_up"):
            return d
    return {"action": "do"}


def _has_decision(text: str) -> bool:
    return bool(re.search(r'"action"\s*:\s*"(do|split|give_up)"', text or ""))


def _subtasks(d: dict, limits: Limits) -> list[str]:
    raw = d.get("subtasks") if d.get("action") == "split" else None
    if not isinstance(raw, list):
        return []
    out = [str(s).strip() for s in raw if str(s).strip()]
    return out[: limits.max_children]


class RecursiveSolver:
    def __init__(self, decide: Decider, run: Runner, limits: Limits | None = None, on_event=None,
                 budget: TaskBudget | None = None) -> None:
        self.decide = decide
        self.run = run
        self.limits = limits or Limits()
        self.on_event = on_event or (lambda *_: None)
        self.budget = budget
        self.nodes = 0

    def solve(self, goal: str, context: str = "", depth: int = 0) -> TaskNode:
        node = TaskNode(goal=goal, depth=depth)
        if self.nodes >= self.limits.max_nodes:
            node.status = "skipped"
            node.result = "node budget used up"
            return node
        if self.budget is not None and self.budget.exhausted:
            node.status = "skipped"
            node.result = "token budget used up"
            return node
        self.nodes += 1
        self.on_event("task", node)

        if depth >= self.limits.max_depth:
            node.why = f"depth limit {self.limits.max_depth} reached: must be done directly"
            subtasks = []
        else:
            subtasks = self._plan(node, context)
        if not subtasks:
            self._do(node, context)
        else:
            node.planned = len(subtasks)
            self.on_event("split", node)
            self._split(node, subtasks, context)
        self.on_event("done", node)
        return node

    def _plan(self, node: TaskNode, context: str) -> list[str]:
        force = ""
        if self.nodes >= self.limits.max_nodes - 1:
            force = " The task budget is almost spent: answer do."
        prompt = DECIDE_PROMPT.format(
            goal=node.goal, ctx=f"Context:\n{context}\n" if context else "", depth=node.depth,
            max_depth=self.limits.max_depth, force=force, max_children=self.limits.max_children,
        )
        text = self.decide(prompt)
        decision = parse_decision(text)
        node.why = str(decision.get("why") or "").strip()[:200]
        if not node.why and not _has_decision(text):
            node.why = "planner gave no usable answer: defaulted to do"
        return _subtasks(decision, self.limits)

    def _do(self, node: TaskNode, context: str) -> None:
        ok, text = self.run(node.goal, context)
        node.status = "done" if ok else "failed"
        node.result = text

    def _split(self, node: TaskNode, subtasks: list[str], context: str) -> None:
        queue = list(subtasks)
        while queue:
            goal = queue.pop(0)
            child = self.solve(goal, self._child_context(node, context), node.depth + 1)
            node.children.append(child)
            if child.status == "done":
                continue
            # a failed or skipped child: replan the rest once or twice, else the parent fails
            if node.replans >= self.limits.max_replans or child.status == "skipped":
                node.status = "failed"
                node.result = f"sub-task failed: {child.goal[:80]}: {child.result[:300]}"
                return
            node.replans += 1
            child.replaced = True  # provisional: undone below if the replan gives nothing
            self.on_event("replan", node)
            fix = self._replan(node, child, queue)
            if not fix:
                child.replaced = False
                node.status = "failed"
                node.result = f"sub-task failed, no recovery: {child.goal[:80]}"
                return
            queue = fix + queue  # the replan replaces the failed step; the sub-tasks after it still run
        node.status = "done"
        node.result = "\n".join(f"- {c.goal[:80]}: {c.result[:300]}" for c in node.children if c.status == "done")

    def _replan(self, node: TaskNode, failed: TaskNode, pending: list[str]) -> list[str]:
        done = "\n".join(f"- {c.goal[:100]}" for c in node.children if c.status == "done") or "(nothing)"
        queued = "\n".join(f"- {g[:100]}" for g in pending) or "(nothing)"
        # each new sub-task costs at least one node: never plan more than the budget can still run
        max_new = max(1, min(self.limits.max_replan_children, self.limits.max_nodes - self.nodes))
        text = self.decide(REPLAN_PROMPT.format(
            goal=node.goal, done=done, failed=failed.goal, failure=failed.result[:600], pending=queued, max_new=max_new))
        return _subtasks(parse_decision(text), self.limits)[:max_new]

    @staticmethod
    def _child_context(node: TaskNode, context: str) -> str:
        parts = [f"Parent task: {node.goal}"]
        parts += [f"Finished sibling: {c.goal[:100]} -> {c.result[:300]}" for c in node.children if c.status == "done"]
        if context:
            parts.insert(0, context)
        return "\n".join(parts)[-3000:]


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


def engine_callbacks(engine, workdir: Path, planner: str | None = None, builder: str | None = None,
                     budget: TaskBudget | None = None, *, turn_id: str = "", chat_key: str = "") -> tuple[Decider, Runner]:
    """Wire the solver to a `WakeupEngine`: the planner answers in plan mode (defaulting to `agy-cheap` when
    available and healthy), leaves run in build mode. Leaves share `workdir` (no per-task worktree) so a later
    sub-task builds on what an earlier one wrote. With `budget`, each call's tokens are charged to it; pass the
    same object to `RecursiveSolver` so it stops when the budget is spent."""

    def decide(prompt: str) -> str:
        lane = planner or _default_planner(engine, prompt)
        out = engine.execute_once(
            lane, prompt, workdir, use_worktree=False, mode="plan",
            call_meta={"turn_id": turn_id, "chat_key": chat_key, "role": "tree_plan",
                       "route_reason": "recursive task planner"},
        )
        if budget is not None:
            budget.charge_plan(*_outcome_usage(out))
        return out.response_text

    def run(goal: str, context: str) -> tuple[bool, str]:
        prompt = f"{context}\n\nYour task: {goal}" if context else goal
        lane = builder or engine.choose_agent(prompt=prompt).agent
        out = engine.execute_once(
            lane, prompt, workdir, use_worktree=False, mode="build",
            call_meta={"turn_id": turn_id, "chat_key": chat_key, "role": "tree_exec",
                       "route_reason": "recursive leaf execution"},
        )
        if budget is not None:
            budget.charge_exec(*_outcome_usage(out))
        check_ok = out.check is None or out.check.passed
        ok = out.result.exit_code == 0 and out.verdict.status != "rejected" and check_ok
        return ok, out.response_text.strip()

    return decide, run
