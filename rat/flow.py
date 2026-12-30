"""The graph of one chat turn, as data. Pure: `turn_flow` runs the nodes, this module says what comes next.

A node is one step of a turn. When it is done, the driver turns its outcome into facts and `next_edge` picks the first
row that applies. A row whose target is shut or used up is passed over, so the row after it says how the turn ends.
The model never picks the next step.

A go-on order (`rat.order`) adds two nodes: a good ending leads to `ask`, which looks at the question the reply ends with,
and `go_on` works on. Without an order neither is ever entered."""
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

CALLS = ("do", "continue", "stronger", "fix", "add_test", "go_on")  # the nodes that call a model
LIMITS: Mapping[str, int] = {"continue": 1, "stronger": 1, "fix": 2, "add_test": 1, "go_on": 3}
GOOD_ENDS = ("answered", "passed", "proven", "not checked")
ENDS = (*GOOD_ENDS, "failed", "stopped", "cancelled", "done", "needs you")


@dataclass(frozen=True)
class Edge:
    node: str
    fact: str
    to: str  # a node or one of ENDS
    reason: str = ""


@dataclass(frozen=True)
class Step:
    """One visit of a node, for the path line and `/graph`."""
    node: str
    fact: str = ""
    ok: bool = True
    note: str = ""


@dataclass(frozen=True)
class FlowResult:
    end: str
    reason: str
    path: tuple[Step, ...]
    changed: bool
    order: bool = False  # the turn was a go-on order
    proof: str = ""  # the good end an order's work reached last, before `ask`


def _attempt(node: str) -> tuple[Edge, ...]:
    return (
        Edge(node, "stalled", "stopped", "the last round repeated the same answer"),
        Edge(node, "looped", "stopped", "rat stopped a repeated tool call"),
        Edge(node, "capped", "continue", "the run hit its cap"),
        Edge(node, "capped", "stopped", "the run hit its cap"),
        Edge(node, "asked", "stronger", "the model asked for a stronger one"),
        Edge(node, "failed", "stronger", "the run failed"),
        Edge(node, "failed", "failed", "the run failed"),
        Edge(node, "unchanged", "answered", "no file changed"),
        Edge(node, "changed", "rules", "files changed"),
    )


_NO_TEST = "no test covers it"

EDGES: tuple[Edge, ...] = (
    *_attempt("do"), *_attempt("continue"), *_attempt("stronger"), *_attempt("go_on"),
    Edge("rules", "unreadable", "failed", "the rules file cannot be read"),
    Edge("rules", "broken", "fix", "the change breaks a rule"),
    Edge("rules", "broken", "failed", "the change breaks a rule"),
    Edge("rules", "fine", "check", "no rule is broken"),
    Edge("check", "red", "fix", "the check failed"),
    Edge("check", "red", "failed", "the check failed"),
    Edge("check", "green", "prove", "the check passed"),
    Edge("check", "green", "passed", "the check passed"),
    Edge("check", "unchecked", "not checked", "no check ran"),
    Edge("fix", "looped", "stopped", "rat stopped a repeated tool call"),
    Edge("fix", "capped", "stopped", "the fix hit its cap"),
    Edge("fix", "failed", "failed", "the fix run failed"),
    Edge("fix", "changed", "rules", "judge the whole change again"),
    Edge("prove", "old_fails", "proven", "a test fails without this change"),
    Edge("prove", "old_passes_bug", "add_test", _NO_TEST),
    Edge("prove", "old_passes_bug", "passed", _NO_TEST),
    Edge("prove", "old_passes", "passed", _NO_TEST),
    Edge("prove", "unknown", "passed", "cannot tell what the old code does"),
    Edge("add_test", "idle", "passed", _NO_TEST),
    Edge("add_test", "looped", "not checked", "rat stopped a repeated tool call"),
    Edge("add_test", "capped", "not checked", "the run that adds a test hit its cap"),
    Edge("add_test", "failed", "not checked", "the run that adds a test failed"),
    Edge("add_test", "changed", "rules", "judge the whole change again"),
    Edge("ask", "no_question", "done", "nothing is left to do"),
    Edge("ask", "whats_next", "done", "the goal is reached"),
    Edge("ask", "yours", "needs you", "this question is yours"),
    Edge("ask", "idle", "needs you", "it asked again without changing a file"),
    Edge("ask", "spent", "stopped", "the order's limit is used up"),
    Edge("ask", "go", "go_on", "a safe step is left"),
    Edge("ask", "go", "needs you", "3 go-ons are used"),
)


def after(edge: Edge, order: bool) -> str:
    """Where `edge` leads: in an order, a good ending is not the end yet."""
    return "ask" if order and edge.to in GOOD_ENDS else edge.to


def next_edge(node: str, facts: frozenset[str], visits: Mapping[str, int],
              limits: Mapping[str, int] = LIMITS, shut: frozenset[str] = frozenset()) -> Edge:
    """The row that applies after `node`. `visits` counts the visits so far; a node in `shut` cannot be entered now."""
    if "cancelled" in facts:
        return Edge(node, "cancelled", "cancelled", "you stopped it")
    if "refs" in facts:
        return Edge(node, "refs", "stopped", "git changed without your yes")
    for edge in EDGES:
        if edge.node != node or edge.fact not in facts:
            continue
        if edge.to in ENDS:
            return edge
        if edge.to not in shut and visits.get(edge.to, 0) < limits.get(edge.to, 1_000):
            return edge
    raise ValueError(f"the turn graph has no way on from {node} with {sorted(facts)}")


# Words that name something broken. "sửa" alone also means "change", so it does not count.
_BUG_RE = re.compile(
    r"\b(?:fix(?:es|ed|ing)?|bugs?|broken|crash(?:es|ed|ing)?|regressions?|lỗi|hỏng)\b|\bTraceback \(most recent call",
    re.I)


def is_bug(prompt: str) -> bool:
    """The request is about something broken, so a test that fails without the change is worth one more call."""
    return bool(_BUG_RE.search(prompt or ""))


_RED_RE = re.compile(r"\b(?:fail(?:s|ed|ing|ures?)?|red|green|pass(?:es|ing)?|ci|đỏ)\b", re.I)
_CHECK_RE = re.compile(r"\b(?:tests?|checks?|lint(?:er|s)?)\b", re.I)


def wants_check_repaired(prompt: str) -> bool:
    """The request is about the project check itself, so a failure from before the turn is the work, not an excuse."""
    return bool(_RED_RE.search(prompt or "")) or is_bug(prompt) and bool(_CHECK_RE.search(prompt))


def draw_map() -> list[str]:
    """The whole graph, one row per edge. The four attempt nodes share their rows."""
    rows, last = [], ""
    for e in EDGES:
        if e.node in ("continue", "stronger", "go_on"):
            continue
        name = "do, continue, stronger, go_on" if e.node == "do" else e.node
        rows.append(f"{name if name != last else '':<30} {e.fact:<15} → {e.to}")
        last = name
    limits = " · ".join(f"{n} {k}×" for n, k in LIMITS.items())
    return [*rows, f"in an order, {', '.join(GOOD_ENDS)} lead to ask", f"at most: {limits}"]


def reason_for(node: str, fact: str) -> str:
    return next((e.reason for e in EDGES if e.node == node and e.fact == fact), "")


def path_text(path: Sequence[Step]) -> str:
    """"do ✓ → check ✗ → fix ✓". `rules` shows only when it stopped something, `check` and `prove` only when they gave an answer, `ask` never."""
    quiet = [s for s in path if s.node == "rules" and s.ok or s.node == "ask" or s.fact in ("unchecked", "unknown")]
    return " → ".join(f"{s.node} {'✓' if s.ok else '✗'}" for s in path if s not in quiet)
