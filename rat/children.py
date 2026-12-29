"""Chats that a chat opens by itself, for the parts of its job: `python -m rat.children open -- '<job>' '<job>'`.

An agent runs that inside its turn and ends the turn. ExecutionManager.run_children starts the children one after the
other and, when all of them have ended, sends their results to the chat that opened them, which then goes on. A child
may open its own children. Depth, number and tokens are limited for the whole family.

The state is the links file of `rat.subchat`: a child opened here has "by": "agent", and the chat the user types in has
an entry that only names the current "family" (one request of the user and every chat opened for it).
"""
from __future__ import annotations

import json
import os
import shlex
import sys
import time
import uuid
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

from rat import jobs, subchat
from rat.ask import parse_ask
from rat.jsonio import file_lock
from rat.turn_budget import loop_token_budget

MAX_LEVELS = 3  # the chat the user types in is level 1
MAX_CHILDREN = 6
MAX_FAMILY = 12
STALE_S = 3600.0  # left waiting this long after RAT was closed: not started by surprise when it opens again
WAKE_HEAD = "[SMALLER CHATS ENDED"
SETTLED = frozenset({"done", "failed", "cancelled", "skipped"})  # the others: waiting, running, open, asks


class Refused(Exception):
    """Why no child was opened, in words for the agent."""


Links = dict[str, dict]


@contextmanager
def editing(store, project: Path) -> Iterator[Links]:
    """The links, saved when the block ends."""
    with file_lock(subchat._links_file(store, project)):
        links = subchat.load_links(store, project)
        before = json.dumps(links)
        yield links
        if json.dumps(links) != before:  # the shell looks every few seconds
            subchat._save_links(store, project, links)


def by_agent(link: dict | None) -> bool:
    return bool(link and link.get("by") == "agent" and link.get("parent"))


def name_of(task: str) -> str:
    """'circle area' of 'circle area: Work in …': the prompt asks for a name first; without one, the job's first line."""
    first = task.strip().splitlines()[0].strip()
    name, colon, _ = first.partition(": ")
    return name if colon and len(name) <= 40 and "/" not in name else first


def _top(links: Links, chat_id: str) -> str:
    return [chat_id, *subchat.ancestors(links, chat_id)][-1]


def _family(links: Links, family: str) -> list[str]:
    return [cid for cid, link in links.items() if by_agent(link) and link.get("family") == family]


def _tokens(store, project: Path, chat_ids: Sequence[str]) -> int:
    return sum(t.tokens or 0 for cid in chat_ids for t in store.load_turns(project, chat_id=cid))


def open_children(store, project: Path, parent_id: str, tasks: Sequence[str], owner: int) -> list[str]:
    """Make one waiting chat per task under `parent_id`; raises Refused, and opens none, when a limit is in the way."""
    tasks = [t.strip() for t in tasks]
    if not tasks or not all(tasks):
        raise Refused("each job needs a description")
    with editing(store, project) as links:
        if len(subchat.ancestors(links, parent_id)) + 1 >= MAX_LEVELS:
            raise Refused(f"this chat is at the deepest level ({MAX_LEVELS})")
        top = links.setdefault(_top(links, parent_id), {})
        family = str(top.setdefault("family", uuid.uuid4().hex[:8]))
        members = _family(links, family)
        if sum(links[c]["parent"] == parent_id for c in members) + len(tasks) > MAX_CHILDREN:
            raise Refused(f"a chat opens at most {MAX_CHILDREN} smaller ones")
        if len(members) + len(tasks) > MAX_FAMILY:
            raise Refused(f"one request opens at most {MAX_FAMILY} chats")
        if _tokens(store, project, members) >= loop_token_budget():
            raise Refused(f"the shared cap of {loop_token_budget():,} tokens is used up")
        made = []
        for task in tasks:
            cid = f"s-{uuid.uuid4().hex[:6]}"
            links[cid] = {"parent": parent_id, "kind": "sub", "by": "agent", "task": task, "status": "waiting",
                          "family": family, "project": str(project), "owner": owner, "boot": jobs._boot_time(),
                          "created": time.time()}
            made.append(cid)
    for cid, task in zip(made, tasks):
        store.rename_chat(project, cid, f"↳ {name_of(task)}"[:60])
        store.ensure_chat(project, cid)
    return made


def new_request(store, project: Path, chat_id: str, prompt: str) -> None:
    """The user asks for something new in this chat: what it opens from now on is a new family, with a fresh cap."""
    if prompt.startswith((WAKE_HEAD, "[JOB ")) or "family" not in subchat.load_links(store, project).get(chat_id, {}):
        return
    with editing(store, project) as links:
        if not links.get(chat_id, {}).get("parent"):
            links.pop(chat_id, None)


def _waits_for(links: Links, chat_id: str) -> list[str]:
    """The children whose end `chat_id` has not been told yet."""
    return [c for c, link in links.items() if by_agent(link) and link["parent"] == chat_id and not link.get("told")]


def turn_ended(store, project: Path, chat_id: str, *, ok: bool, cancelled: bool, card: str, text: str) -> bool:
    """Note how a chat's turn ended. True when nothing is to be sent up now: the result of a chat opened by an agent
    goes up with the wake-up, and a /tree step has ended with its tree, so what is said there later is only an answer."""
    links = subchat.load_links(store, project)
    if links.get(chat_id, {}).get("by") == "tree":
        return True
    child = by_agent(links.get(chat_id))
    if not child and not (cancelled and _waits_for(links, chat_id)):
        return False
    with editing(store, project) as links:
        if cancelled:
            for cid in _waits_for(links, chat_id):
                if links[cid]["status"] == "waiting":
                    links[cid].update(status="cancelled", told=True)
        link = links.get(chat_id, {})
        if child and not link.get("told"):
            ask = parse_ask(text or "")[1]
            if cancelled:
                link.update(status="cancelled", card=card)
            elif _waits_for(links, chat_id):
                link["status"] = "open"
            elif ask is not None and ask.from_agent:
                link["status"] = "asks"
            else:
                link.update(status="done" if ok else "failed", card=card)
    return child


def is_mine(link: dict) -> bool:
    """May this process run it? Yes when it opened it, or when the window that did is gone."""
    owner = int(link.get("owner") or 0)
    return not owner or owner == os.getpid() or not jobs._alive(owner) or jobs._from_older_boot(link)


def drop_stale(links: Links) -> None:
    for link in links.values():
        if (by_agent(link) and link["status"] == "waiting" and int(link.get("owner") or 0) != os.getpid() and is_mine(link)
                and time.time() - float(link.get("created") or 0) > STALE_S):
            link.update(status="cancelled", told=True)


def skip_over_cap(store, project: Path, links: Links) -> None:
    for family in {link["family"] for link in links.values() if by_agent(link) and link["status"] == "waiting"}:
        members = _family(links, family)
        if _tokens(store, project, members) < loop_token_budget():
            continue
        for cid in members:
            if links[cid]["status"] == "waiting":
                links[cid].update(status="skipped", card=subchat.result_card(
                    cid, name_of(links[cid]["task"])[:60],
                    f"not started: the shared cap of {loop_token_budget():,} tokens is used up", False, head="skipped"))


def next_waiting(links: Links) -> str | None:
    """The deepest one first, so a branch is finished before the next one starts; else in the order they were opened."""
    ready = [c for c, link in links.items() if by_agent(link) and link["status"] == "waiting" and is_mine(link)]
    return max(ready, key=lambda c: len(subchat.ancestors(links, c)), default=None)


def finished_parents(links: Links) -> list[str]:
    """Chats whose children have all ended and that have not been told."""
    parents = dict.fromkeys(link["parent"] for link in links.values() if by_agent(link) and not link.get("told"))
    return [p for p in parents if all(links[c]["status"] in SETTLED and is_mine(links[c]) for c in _waits_for(links, p))]


def wake_message(links: Links, parent_id: str) -> str:
    kids = [links[c] for c in _waits_for(links, parent_id)]
    how = ", ".join(f"{n} {word}" for word in ("done", "failed", "cancelled", "skipped")
                    if (n := sum(k["status"] == word for k in kids)))
    # "@name" in a prompt attaches that file; a result must not do that
    cards = "\n\n".join(str(k.get("card") or f"[{k['status']}] {k['task']}") for k in kids).replace("@", "@\u200b")
    return (f"{WAKE_HEAD}: {how}]\n\n{cards}\n\nGo on with your task from these results. Look at what they changed "
            "before you build on it, and do yourself what failed or was skipped.")


def waiting_parents(links: Links) -> set[str]:
    return {link["parent"] for link in links.values() if by_agent(link) and link["status"] not in SETTLED}


def prompt_hint(store, project: Path, chat_id: str) -> str:
    """Tells the agent how to split its job; empty where nothing would run the children, and at the deepest level."""
    if jobs._chat.get() is None or not jobs.OWNER_PID:
        return ""
    if len(subchat.ancestors(subchat.load_links(store, project), chat_id)) + 1 >= MAX_LEVELS:
        return ""
    run = f"{shlex.quote(sys.executable)} -m rat.children open -- '<short name>: <job>' '<short name>: <job>'"
    return (
        "[SMALLER CHATS: before you start, count the parts of the task that have files or tests of their own. With three or "
        f"more, do not do them in this chat: run `{run}`, then end your turn. Each job becomes a chat of its own that knows "
        "only the job text, so name the files and what done means. They run one after the other in this folder, and you get "
        "their results in a new message; then you join the parts and check the whole. With fewer parts, do the work here.]"
    )


def main(args: list[str]) -> int:
    from rat.config import load_config
    from rat.store import WorkspaceStore

    tasks = args[2:] if args[:2] == ["open", "--"] else args[1:] if args[:1] == ["open"] else []
    project, chat_id = os.environ.get("RAT_JOB_PROJECT", ""), os.environ.get("RAT_JOB_CHAT", "")
    if not tasks:
        print("usage: python -m rat.children open -- '<job>' ['<job>' ...]", file=sys.stderr)
        return 2
    if not project or not chat_id:
        print("no chat to open them under: this works only inside a RAT chat", file=sys.stderr)
        return 1
    cfg = load_config()
    if raw := os.environ.get("RAT_JOBS_DIR"):
        cfg = replace(cfg, state_dir=Path(raw).parent)
    try:
        made = open_children(WorkspaceStore(cfg), Path(project), chat_id, tasks, int(os.environ.get("RAT_JOB_OWNER") or 0))
    except Refused as why:
        print(f"not opened: {why}; do the work here", file=sys.stderr)
        return 1
    print("\n".join(f"opened {cid}: {name_of(task)[:80]}" for cid, task in zip(made, tasks)))
    print("End your turn now; their results arrive as a new message.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
