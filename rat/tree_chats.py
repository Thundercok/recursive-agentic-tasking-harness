"""The chats of a /tree: one for the tree, one for each of its steps, under the chat it was started in.

The tree runs its steps itself (rat.tree). This writes down what was said: a turn for every attempt, with the agent's
answer, what the check found and the change. So a step is in ^O, can be read, and can be asked something afterwards.
Nothing here may stop a tree: an error is logged, and the tree goes on without its chats."""
from __future__ import annotations

import hashlib
import re
from collections.abc import Callable
from functools import wraps
from pathlib import Path
from typing import TYPE_CHECKING

from rat import subchat
from rat.children import editing, name_of
from rat.lanes import canonical
from rat.log import warn
from rat.store import SessionTurn

if TYPE_CHECKING:
    from rat.tree import CallResult, Node, Tree

_STATE = {"done": "done", "unverified": "done", "failed": "failed", "skipped": "skipped"}
_NO_NAME = re.compile(r"(?:step|leaf|node|task|s|t|n)?[ _.-]?\d+|\w", re.I)  # "step-1" and "a" say nothing


def _never_stops_the_tree(write: Callable) -> Callable:
    @wraps(write)
    def wrapped(self: "StepChats", *args, **kw) -> None:
        if not self.above:
            return
        try:
            write(self, *args, **kw)
        except Exception:
            warn("tree %s: its chats could not be written", self.tree.id)

    return wrapped


class StepChats:
    def __init__(self, store, project: Path, tree: "Tree") -> None:
        self.store, self.project, self.tree = store, project, tree
        self.above = tree.chat_id  # the chat /tree was typed in; "" for `rat tree`, which has none

    def _id(self, node_id: str) -> str:
        """The same for a resumed tree. The direct attempt and the plan belong to the tree's own chat."""
        name = "" if node_id in ("root", "plan") else node_id
        return f"t-{hashlib.sha256(f'{self.tree.id}/{name}'.encode()).hexdigest()[:6]}"

    def _mark(self, node_id: str, status: str) -> None:
        self._mark_all({node_id: status})

    def _mark_all(self, states: dict[str, str]) -> None:
        nodes = {n.id: n for n in self.tree.nodes}
        new: dict[str, str] = {}
        with editing(self.store, self.project) as links:
            for node_id, status in states.items():
                cid, node = self._id(node_id), nodes.get(node_id)
                if cid not in links:
                    goal = node.goal if node else self.tree.goal
                    links[cid] = {"parent": (self._id(node.parent) if node.parent else self._id("root")) if node else self.above,
                                  "kind": "sub", "by": "tree", "task": goal}
                    short = name_of(goal) if goal and _NO_NAME.fullmatch(node_id) else node_id
                    new[cid] = short if node else f"tree: {name_of(goal)}"
                links[cid]["status"] = status
        for cid, title in new.items():
            self.store.rename_chat(self.project, cid, f"↳ {title}"[:60])
            self.store.ensure_chat(self.project, cid)

    @_never_stops_the_tree
    def event(self, kind: str, node: "Node | None") -> None:
        if kind in ("tree_start", "tree_resume"):
            self._mark("root", "running")
        elif kind == "plan_end":
            self._mark_all({n.id: "waiting" for n in self.tree.nodes})
            steps = "\n".join(f"- {n.id}: {n.goal.splitlines()[0]}" for n in self.tree.nodes)
            self._add("root", SessionTurn.make(subchat.SUBCHAT_AGENT, "plan the steps", f"{self.tree.plan_why}\n\n{steps}".strip(), "ok"))
        elif kind == "node_start" and node is not None and node.id != "root":
            self._mark(node.id, "running")
        elif kind == "node_end" and node is not None and node.id != "root":
            self._mark(node.id, _STATE.get(node.status, "cancelled"))
        elif kind == "tree_end":
            self._end()

    def _end(self) -> None:
        t = self.tree
        state = _STATE.get(t.status, "cancelled")
        self._mark_all({"root": state} | {n.id: "cancelled" for n in t.nodes if n.status not in _STATE})
        rows = [f"- {n.id}: {n.status}{f' · {n.result}' if n.result else ''}" for n in t.nodes if not n.group]
        text = "\n".join([t.reason or t.root.result or t.status, *rows])
        title = name_of(t.goal)[:60]
        card = subchat.result_card(self._id("root"), f"tree {title}", text, state == "done", head=t.status)
        self.store.append_turn(self.project, SessionTurn.make(
            subchat.SUBCHAT_AGENT, f"/tree {title}", card, "ok" if state == "done" else "failed"), chat_id=self.above)

    @_never_stops_the_tree
    def attempt(self, node: "Node", res: "CallResult", ok: bool, diff: str) -> None:
        """One attempt has ended, its check too."""
        found = "\n".join([node.result, *(node.error_lines if not ok else [])]).strip()
        said = (res.text or res.error or "").strip()
        self._add(node.id, SessionTurn.make(
            canonical(res.lane) if res.lane else subchat.SUBCHAT_AGENT, node.goal,
            f"{said}\n\n{found}" if found and found not in said else said, "verified" if ok else "rejected",
            diff=diff, tokens=res.tokens, model=res.model))

    def _add(self, node_id: str, turn: SessionTurn) -> None:
        self.store.append_turn(self.project, turn, chat_id=self._id(node_id))
