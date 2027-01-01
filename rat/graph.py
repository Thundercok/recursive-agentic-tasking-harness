"""The /tree plan model: what a planner's answer must satisfy, and which steps may run when. Pure: no files, no calls.

`depends_on` needs the other step to succeed. `after` only waits for it to end: code adds it between steps that may
write the same file.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Callable

from jsonschema import Draft202012Validator

NodeStatus = str  # waiting | running | needs_you | done | failed | skipped

MAX_LEAVES = 8
MAX_CHILDREN = 6


# ── plan schema ──────────────────────────────────────────────────────────────

_LEAF_PROPS = {
    "id": {"type": "string", "pattern": "^[A-Za-z0-9_.-]{1,24}$"},
    "goal": {"type": "string", "minLength": 1},
    "files": {"type": "array", "items": {"type": "string"}},
    "depends_on": {"type": "array", "items": {"type": "string"}},
    "check": {"type": "string"},
    "no_check": {"type": "string"},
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
    after: list[str] = field(default_factory=list)  # steps that must end first, whether or not they succeed
    no_check: str = ""  # why there is no check
    parent: str = ""  # the group this leaf belongs to; "" at depth 1
    group: bool = False  # a node with children: it never runs itself, it is done when its children are
    repair: bool = False  # added by code when the project check failed after the steps; not one of the planned steps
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
    brief: str = ""  # RAT_PTR=1: the pinned pointer of its brief (ref tree/<id>/<node>/brief)
    report: str = ""  # RAT_PTR=1: the pinned pointer of its report (ref tree/<id>/<node>/report)
    stale: str = ""  # RAT_PTR=1: whether what it read changed before its merge, with up to 5 paths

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
    errors = _graph_errors(nodes) + [e for n in nodes if not n.group for e in leaf_errors(n)]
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
                check=str(item.get("check") or "").strip(), no_check=str(item.get("no_check") or "").strip(),
                parent=parent, group=group)


def _graph_errors(nodes: list[Node]) -> list[str]:
    ids = [n.id for n in nodes]
    errors = [f"id {i!r} is used twice" for i in sorted({i for i in ids if ids.count(i) > 1})]
    errors += [f"id {i!r} is reserved" for i in ids if re.fullmatch(r"root|fix\d+", i)]  # fix<N>: repair steps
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


def leaf_errors(leaf: Node) -> list[str]:
    """What is wrong with one step by itself: a path that is not inside the folder, or nothing to prove it done."""
    errors = []
    for f in leaf.files:
        if f.startswith(("/", "~")) or re.match(r"[A-Za-z]:", f) or ".." in PurePosixPath(f).parts:
            errors.append(f"{leaf.id}: file {f!r} must be a path inside the folder")
        elif "*" in f or "?" in f:  # "[" is left alone: "app/[id]/page.tsx" is a real path
            errors.append(f"{leaf.id}: file {f!r} has a wildcard: name the file or its folder")
    if not leaf.check and not leaf.no_check:
        errors.append(f"{leaf.id}: give a check, or no_check with the reason there is none")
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
    # `after` counts only while the step still waits: an ended step's order no longer matters, and a later replan may
    # make the step it waited for depend on it
    deps = {n.id: _leaf_deps(nodes, n) | set(n.after if n.status == "waiting" else ()) for n in leaves}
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


def _parts(path: str) -> tuple[str, ...]:
    return PurePosixPath(path.casefold()).parts  # the default macOS file system ignores case: A.py is a.py


def _same_or_holds(x: str, y: str) -> bool:
    """Whether the paths are the same, or one is a folder holding the other."""
    return all(p == q for p, q in zip(_parts(x), _parts(y)))


def _shared(a: Node, b: Node) -> str:
    """The first path both steps may write; "" when none. Both must name files."""
    for x in a.files:
        for y in b.files:
            if _same_or_holds(x, y):
                return x if len(_parts(x)) >= len(_parts(y)) else y
    return ""


def files_outside(leaf: Node, changed: list[str]) -> list[str]:
    """The changed files that are not among the step's `files`. A step that names no files may change anything."""
    return [c for c in changed if leaf.files and not any(_same_or_holds(c, f) for f in leaf.files)]


def _is_cache(name: str) -> bool:
    return "__pycache__" in _parts(name) or name.casefold().endswith(".pyc")


def python_caches(leaf: Node, changed: list[str]) -> list[str]:
    """The changed files that Python left behind by running. One the step names itself (not just a folder around it)
    is its work."""
    named = [f for f in leaf.files if _is_cache(f)]
    return [c for c in changed if _is_cache(c) and not any(_same_or_holds(c, f) for f in named)]


def may_overlap(a: Node, b: Node) -> bool:
    """Whether the two steps may write the same file. A step that names no files may write anything."""
    return not a.files or not b.files or bool(_shared(a, b))


def serialize_writers(nodes: list[Node], rank: Callable[[Node], int] | None = None) -> list[str]:
    """Order every pair of steps that may write the same file (adds `after` edges in place): the lower rank runs
    first, plan order by default. Returns one note per edge."""
    leaves = [n for n in nodes if not n.group]
    before = {n.id: _leaf_deps(nodes, n) | set(n.after) for n in leaves}

    def waits_for(a: str, b: str) -> bool:  # directly or through other steps
        seen, todo = set(), [a]
        while todo:
            for d in before.get(todo.pop(), ()):
                if d == b:
                    return True
                if d not in seen:
                    seen.add(d)
                    todo.append(d)
        return False

    ordered = sorted(leaves, key=rank) if rank else leaves
    notes = []
    for j, later in enumerate(ordered):
        for first in reversed(ordered[:j]):  # nearest first, so a chain needs no edge to the steps further back
            if not may_overlap(first, later) or waits_for(later.id, first.id) or waits_for(first.id, later.id):
                continue
            later.after.append(first.id)
            before[later.id].add(first.id)
            unnamed = next((n.id for n in (first, later) if not n.files), "")
            why = f"{unnamed} names no files" if unnamed else f"both may change {_shared(first, later)}"
            notes.append(f"{later.id} waits for {first.id}: {why}")
    return notes


def ready_leaves(nodes: list[Node]) -> list[Node]:
    """Waiting steps that may start now: their dependencies are done and the steps they wait for have ended."""
    by_id = {n.id: n for n in nodes}
    seen: set[str] = set()

    def ended(i: str) -> bool:
        n = by_id[i]
        if n.status != "skipped":
            return n.status in ("done", "failed")
        if i in seen:  # already looked at, or a cycle in an odd saved file: nothing more to learn from it
            return True
        seen.add(i)
        # a skipped step never ran, so it passes its own wait on: whatever it waited for may still be running
        return all([ended(d) for d in _leaf_deps(nodes, n) | set(n.after)])

    ready = []
    for n in nodes:
        if n.group or n.status != "waiting" or any(by_id[d].status != "done" for d in _leaf_deps(nodes, n)):
            continue
        seen.clear()
        if all([ended(d) for d in n.after]):
            ready.append(n)
    return ready
