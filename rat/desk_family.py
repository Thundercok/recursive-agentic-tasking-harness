"""The smaller chats that a chat of the web app opened (rat.children), run by the web turn that opened them.

A terminal has a loop that starts them; the web app has only the process of one turn. So when that turn ends, the same
process runs its family: the waiting chats one after the other, and each chat again once all it opened have ended.
Nothing is left to start later: when the page is closed or the agent is out of turns, the rest is dropped.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from rat import children, subchat
from rat.store import SessionTurn, WorkspaceStore


@dataclass(frozen=True)
class Step:
    chat_id: str
    prompt: str
    name: str  # what the user reads while it runs
    wakes: bool  # a chat that goes on with the results of the ones it opened
    ended: int
    total: int


def _family_of(links: children.Links, chat_id: str) -> str:
    top = [chat_id, *subchat.ancestors(links, chat_id)][-1]
    return str(links.get(top, {}).get("family") or "")


def _ours(links: children.Links, family: str) -> children.Links:
    """The same entries, without the chats of other requests: those belong to whoever opened them."""
    return {cid: link for cid, link in links.items() if not children.by_agent(link) or link.get("family") == family}


def next_step(store: WorkspaceStore, folder: Path, chat_id: str) -> Step | None:
    """What to run next for the request `chat_id` is part of, marked as running; None when nothing is left to run."""
    family = _family_of(subchat.load_links(store, folder), chat_id)
    if not family:
        return None
    with children.editing(store, folder) as every:
        links = _ours(every, family)
        children.skip_over_cap(store, folder, links)
        members = [link for link in links.values() if children.by_agent(link)]
        ended = sum(link["status"] in children.SETTLED for link in members)
        for parent in children.finished_parents(links):
            message = children.wake_message(links, parent)
            for link in members:
                if link["parent"] == parent:
                    link["told"] = True
            above = links.get(parent, {})
            if children.by_agent(above):
                above["status"] = "running"
            return Step(parent, message, children.name_of(above["task"]) if above.get("task") else "", True, ended, len(members))
        start = children.to_start(links)  # was next_waiting: upstream renamed it; one folder runs one at a time
        child = start[0] if start else None
        if child is None:
            return None
        links[child]["status"] = "running"
        task = links[child]["task"]
        return Step(child, subchat.subchat_framing(task), children.name_of(task), False, ended, len(members))


def drop_waiting(store: WorkspaceStore, folder: Path, chat_id: str) -> None:
    """Nobody will run the rest of this request: say so in the links, or another window starts it by surprise. What was
    finished is written into the chat that asked for it, so it can go on from there when the user returns."""
    family = _family_of(subchat.load_links(store, folder), chat_id)
    if not family:
        return
    with children.editing(store, folder) as every:
        finished: dict[str, list[str]] = {}
        for link in _ours(every, family).values():
            if not children.by_agent(link) or link["status"] == "asks" or link.get("told"):
                continue
            if link["status"] == "done":
                finished.setdefault(link["parent"], []).append(str(link.get("card") or link["task"]))
            elif link["status"] not in children.SETTLED:
                link["status"] = "cancelled"
            link["told"] = True
    for parent, cards in finished.items():
        store.append_turn(folder, SessionTurn.make(subchat.SUBCHAT_AGENT, "smaller chats, stopped early", "\n\n".join(cards), "ok"),
                          chat_id=parent)


def run(store: WorkspaceStore, folder: Path, chat_id: str, go: Callable[[Step], bool]) -> None:
    """Run the family of `chat_id` to its end. `go` runs one step and says whether to carry on."""
    while (step := next_step(store, folder, chat_id)) is not None:
        if not go(step):
            drop_waiting(store, folder, chat_id)
            return
