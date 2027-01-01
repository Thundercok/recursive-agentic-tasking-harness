"""Chats that a chat opens by itself, for the parts of its job: `python -m rat.children open -- '<job>' '<job>'`.

An agent runs that inside its turn and ends the turn. ExecutionManager.run_children starts the children, in one folder one
after the other and in the copies of several projects (rat.across) side by side, and, when all of them have ended, sends their results to the chat that opened them, which then goes on. A child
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
AT_ONCE = 3  # chats that work side by side, each in its own project; a cap on tokens is overrun by two of them at most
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


def folder_of(project: Path, link: dict) -> Path:
    """Where a smaller chat works: with the chat that opened it, or in a project's copy (rat.across)."""
    return Path(link.get("in") or project)


def with_copies(store, project: Path) -> list[Path]:
    """This folder, and the copies in other projects where chats opened from it work: their links hold what these opened."""
    copies = (Path(link["in"]) for link in subchat.load_links(store, project).values() if link.get("in") and not link.get("told"))
    return [project, *(c for c in copies if c.is_dir())]


def level(store, project: Path, chat_id: str, links: Links | None = None) -> int:
    """How deep this chat is: 1 for the chat the user types in. A chat in a project's copy (rat.across) counts on from
    the chat that opened it: the copy's own links start with it, and counted it as level 1."""
    links = subchat.load_links(store, project) if links is None else links
    depth, seen = 1, {str(project)}
    while True:
        depth += len(subchat.ancestors(links, chat_id))
        chat_id = _top(links, chat_id)
        above = str(links.get(chat_id, {}).get("above") or "")
        if not above or above in seen:
            return depth
        seen.add(above)
        links = subchat.load_links(store, Path(above))


def family_size(store, project: Path, links: Links, family: str, seen: frozenset[str] = frozenset()) -> int:
    """Chats opened for one request, also those in the copies of projects and what these opened, as `spent` counts
    their tokens: a chat in a copy counted only its own folder."""
    above = next((Path(link["above"]) for link in links.values() if link.get("above") and link.get("family") == family), None)
    if above is not None and str(above) not in seen:
        return family_size(store, above, subchat.load_links(store, above), family, seen | {str(project)})
    total = 0
    for cid in _family(links, family):
        total += 1
        if links[cid].get("in"):
            total += len(_family(subchat.load_links(store, folder_of(project, links[cid])), family))
    return total


def goes_on(store, links: Links, chat_id: str) -> None:
    """A chat opened from Projects is woken by its own smaller chats: where it is written how it stands, it runs again."""
    if above := links.get(chat_id, {}).get("above"):
        with editing(store, Path(above)) as over:
            if by_agent(over.get(chat_id)) and not over[chat_id].get("told"):
                over[chat_id]["status"] = "running"


def family_of(links: Links, chat_id: str) -> str:
    """The request this chat works for: one of the user, and every chat opened for it."""
    return str(links.setdefault(_top(links, chat_id), {}).setdefault("family", uuid.uuid4().hex[:8]))


def spent(store, project: Path, links: Links, family: str) -> int:
    """Tokens of every chat opened for one request, also of those that work in other projects and what these opened;
    without those the user has seen before they said to go on (rat.across more)."""
    above = next((Path(link["above"]) for link in links.values() if link.get("above") and link.get("family") == family), None)
    if above is not None:
        return spent(store, above, subchat.load_links(store, above), family)
    total = 0
    for cid in _family(links, family):
        folder = folder_of(project, links[cid])
        inside = [c for c in _family(subchat.load_links(store, folder), family)] if links[cid].get("in") else []
        total += sum(t.tokens or 0 for c in (cid, *inside) for t in store.load_turns(folder, chat_id=c))
    return total - _seen(links, family)


def _seen(links: Links, family: str) -> int:
    return max((int(links[c].get("seen") or 0) for c in _family(links, family)), default=0)


def go_on_over_cap(store, project: Path, links: Links, family: str, again: Sequence[str]) -> None:
    """The user said yes to a cap's worth more for this request: what is spent so far no longer counts for it."""
    seen = spent(store, project, links, family) + _seen(links, family)
    for cid in again:
        links[cid]["seen"] = seen


def open_children(store, project: Path, parent_id: str, tasks: Sequence[str], owner: int) -> list[str]:
    """Make one waiting chat per task under `parent_id`; raises Refused, and opens none, when a limit is in the way."""
    tasks = [t.strip() for t in tasks]
    if not tasks or not all(tasks):
        raise Refused("each job needs a description")
    with editing(store, project) as links:
        if level(store, project, parent_id, links) >= MAX_LEVELS:
            raise Refused(f"this chat is at the deepest level ({MAX_LEVELS})")
        family = family_of(links, parent_id)
        members = _family(links, family)
        if sum(links[c]["parent"] == parent_id for c in members) + len(tasks) > MAX_CHILDREN:
            raise Refused(f"a chat opens at most {MAX_CHILDREN} smaller ones")
        if family_size(store, project, links, family) + len(tasks) > MAX_FAMILY:
            raise Refused(f"one request opens at most {MAX_FAMILY} chats")
        if spent(store, project, links, family) >= loop_token_budget():
            raise Refused(f"the shared cap of {loop_token_budget():,} tokens is used up")
        made = []
        worktree = _workers_in_worktrees(project)
        for task in tasks:
            cid = f"s-{uuid.uuid4().hex[:6]}"
            links[cid] = {"parent": parent_id, "kind": "sub", "by": "agent", "task": task, "status": "waiting",
                          "family": family, "project": str(project), "owner": owner, "boot": jobs._boot_time(),
                          "created": time.time(), **({"worktree": True} if worktree else {})}
            made.append(cid)
    for cid, task in zip(made, tasks):
        store.rename_chat(project, cid, f"↳ {name_of(task)}"[:60])
        store.ensure_chat(project, cid)
    from rat.agents import on_children_opened

    on_children_opened(store, project, parent_id, made, list(tasks))
    return made


def _workers_in_worktrees(project: Path) -> bool:
    """Workers of a git repo with a commit run in copies, so they can work side by side and the coordinator stays free."""
    from rat.worktree import has_commit

    return has_commit(project) is True


def new_request(store, project: Path, chat_id: str, prompt: str) -> None:
    """The user asks for something new in this chat: what it opens from now on is a new family, with a fresh cap."""
    if prompt.startswith((WAKE_HEAD, "[JOB ", "[MESSAGE FROM")) or "family" not in subchat.load_links(store, project).get(chat_id, {}):
        return
    with editing(store, project) as links:
        if not {"parent", "above"} & links.get(chat_id, {}).keys():  # one opened from Projects works for that request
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
    if above := links.get(chat_id, {}).get("above"):  # opened from Projects: how it ended is kept there
        return _ended_below(store, project, Path(above), chat_id, ok=ok, cancelled=cancelled, card=card, text=text)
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
            _note_end(link, bool(_waits_for(links, chat_id)), ok=ok, cancelled=cancelled, card=card, text=text)
            from rat.agents import on_child_status

            on_child_status(store, project, chat_id, str(link.get("status") or ""))
    return child


def _ended_below(store, project: Path, above: Path, chat_id: str, *, ok: bool, cancelled: bool, card: str, text: str) -> bool:
    with editing(store, project) as links:
        if cancelled:
            for cid in _waits_for(links, chat_id):
                if links[cid]["status"] == "waiting":
                    links[cid].update(status="cancelled", told=True)
        waits = bool(_waits_for(links, chat_id))
    with editing(store, above) as links:
        link = links.get(chat_id)
        if link and not link.get("told"):
            _note_end(link, waits, ok=ok, cancelled=cancelled, card=card, text=text)
            from rat.agents import on_child_status

            on_child_status(store, above, chat_id, str(link.get("status") or ""))
    return True


def land_worker(store, project: Path, chat_id: str, diff: str) -> str:
    """Put a worktree worker's diff into the folder. Empty when there was nothing to land; otherwise a note for the card."""
    link = subchat.load_links(store, project).get(chat_id) or {}
    if not link.get("worktree") or not (diff or "").strip():
        return ""
    from rat.patch import apply_patch_subset

    ok, err, _ = apply_patch_subset(project, diff, run_before_hooks=False)
    if ok:
        return "applied to the project folder"
    return f"not applied ({err or 'conflict'}); the diff is still in the worktree"


def _note_end(link: dict, waits: bool, *, ok: bool, cancelled: bool, card: str, text: str) -> None:
    ask = parse_ask(text or "")[1]
    if cancelled:
        link.update(status="cancelled", card=card)
    elif waits:
        link["status"] = "open"
    elif ask is not None and ask.from_agent:
        link["status"] = "asks"
    else:
        link.update(status="done" if ok else "failed", card=card)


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
        if spent(store, project, links, family) < loop_token_budget():
            continue
        for cid in members:
            if links[cid]["status"] == "waiting":
                links[cid].update(status="skipped", card=subchat.result_card(
                    cid, name_of(links[cid]["task"])[:60],
                    f"not started: the shared cap of {loop_token_budget():,} tokens is used up", False, head="skipped"))


def to_start(links: Links) -> list[str]:
    """The chats to start: those in projects' copies or in worktrees side by side, else one in the folder.
    The deepest one first, so a branch is finished before the next one starts; else in the order they were opened."""
    ready = [c for c, link in links.items() if by_agent(link) and link["status"] == "waiting" and is_mine(link)]
    ready.sort(key=lambda c: -len(subchat.ancestors(links, c)))
    # "open" too: that one waits for smaller chats, which work in its copy
    at_work = sum(by_agent(link) and bool(link.get("in")) and link["status"] in ("running", "open") for link in links.values())
    apart = [c for c in ready if links[c].get("in")][:max(0, AT_ONCE - at_work)]
    if apart:
        return apart
    if at_work:
        return []
    wt_running = sum(bool(by_agent(link) and link.get("worktree") and link["status"] in ("running", "open"))
                     for link in links.values())
    trees = [c for c in ready if links[c].get("worktree")][:max(0, AT_ONCE - wt_running)]
    if trees:
        return trees
    if wt_running:
        return []
    return [c for c in ready if not links[c].get("in") and not links[c].get("worktree")][:1]


def starts_need_folder(links: Links, starting: Sequence[str]) -> bool:
    """True when a chat about to start will edit the folder itself."""
    return any(not links[c].get("in") and not links[c].get("worktree") for c in starting)


def finished_parents(links: Links) -> list[str]:
    """Chats whose children have all ended and that have not been told."""
    parents = dict.fromkeys(link["parent"] for link in links.values() if by_agent(link) and not link.get("told"))
    return [p for p in parents if all(links[c]["status"] in SETTLED and is_mine(links[c]) for c in _waits_for(links, p))]


GO_ON = ("\n\nGo on with your task from these results. Look at what they changed before you build on it, and do yourself what "
         "failed or was skipped.")


def wake_message(links: Links, parent_id: str, then: str = "") -> str:
    kids = [links[c] for c in _waits_for(links, parent_id)]
    how = ", ".join(f"{n} {word}" for word in ("done", "failed", "cancelled", "skipped")
                    if (n := sum(k["status"] == word for k in kids)))
    # "@name" in a prompt attaches that file; a result must not do that
    cards = "\n\n".join(str(k.get("card") or f"[{k['status']}] {k['task']}") for k in kids).replace("@", "@\u200b")
    return f"{WAKE_HEAD}: {how}]\n\n{cards}{then or GO_ON}"


def waiting_parents(links: Links) -> set[str]:
    return {link["parent"] for link in links.values() if by_agent(link) and link["status"] not in SETTLED}


def prompt_hint(store, project: Path, chat_id: str) -> str:
    """Tells the agent how to split its job; empty where nothing would run the children, and at the deepest level."""
    if jobs._chat.get() is None or not jobs.OWNER_PID:
        return ""
    if level(store, project, chat_id) >= MAX_LEVELS:
        return ""
    run = f"{shlex.quote(sys.executable)} -m rat.children open -- '<short name>: <job>' '<short name>: <job>'"
    return (
        "[SMALLER CHATS: before you start, count the parts of the task that have files or tests of their own. With three or "
        f"more, do not do them in this chat: run `{run}`, then end your turn. Each job becomes a chat of its own that knows "
        "only the job text, so name the files and what done means. In a git repo they run side by side in copies of the "
        "folder; otherwise one after the other in this folder. You get their results in a new message; then you join the "
        "parts and check the whole. With fewer parts, do the work here.]"
    )


def chat_of_this_turn():
    """(store, folder, chat id) of the turn whose agent runs this command; None outside one."""
    from rat.config import load_config
    from rat.store import WorkspaceStore

    project, chat_id = os.environ.get("RAT_JOB_PROJECT", ""), os.environ.get("RAT_JOB_CHAT", "")
    if not project or not chat_id:
        return None
    cfg = load_config()
    if raw := os.environ.get("RAT_JOBS_DIR"):
        cfg = replace(cfg, state_dir=Path(raw).parent)
    return WorkspaceStore(cfg), Path(project), chat_id


def main(args: list[str]) -> int:
    tasks = args[2:] if args[:2] == ["open", "--"] else args[1:] if args[:1] == ["open"] else []
    if not tasks:
        print("usage: python -m rat.children open -- '<job>' ['<job>' ...]", file=sys.stderr)
        return 2
    here = chat_of_this_turn()
    if here is None:
        print("no chat to open them under: this works only inside a RAT chat", file=sys.stderr)
        return 1
    try:
        made = open_children(*here, tasks, int(os.environ.get("RAT_JOB_OWNER") or 0))
    except Refused as why:
        print(f"not opened: {why}; do the work here", file=sys.stderr)
        return 1
    print("\n".join(f"opened {cid}: {name_of(task)[:80]}" for cid, task in zip(made, tasks)))
    print("End your turn now; their results arrive as a new message.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
