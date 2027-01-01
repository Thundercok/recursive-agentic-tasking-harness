"""Smaller chats that a chat of the web app opened. A web turn ends with its process, so their runner is one of its own:

    python -m rat.desk_children <project folder>

It does what the shell does for its chats (ExecutionManager.run_children) for one folder, and ends when nothing is left
to start or to wait for. There is one per folder; its pid file lies beside the links and is read and written only while
the links are locked, so a chat is never handed to a runner that is about to end."""
from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

from rat import across, children, jobs, subchat
from rat.children import Links, by_agent, editing, finished_parents, is_mine
from rat.folder_lock import try_folder
from rat.log import warn
from rat.runtime import ExecutionManager, _signal_host
from rat.store import WorkspaceStore
from rat.turn_spec import host_of, live_turns, write_pid_file

POLL_S = 1.0


def _pid_file(store: WorkspaceStore, folder: Path) -> Path:
    return store._project_dir(folder) / "_runner.json"


def _unfinished(store: WorkspaceStore, links: Links, folder: Path | None = None) -> bool:
    """Is there a chat to start, one that runs, or one to tell that its smaller chats have ended? Also in other projects."""
    from rat.agent_mail import has_pending

    if folder is not None and has_pending(store, folder):
        return True
    return bool(finished_parents(links)) or any(
        by_agent(link) and is_mine(link) and (
            link["status"] in ("waiting", "running")
            or bool(link["status"] == "open" and link.get("in") and _unfinished(
                store, subchat.load_links(store, Path(link["in"])), Path(link["in"]))))
        for link in links.values())


def _start(folder: Path) -> int:
    """A runner that outlives this process and the web server."""
    root = str(Path(__file__).resolve().parent.parent)
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, (root, os.environ.get("PYTHONPATH", ""))))}
    return subprocess.Popen([sys.executable, "-m", "rat.desk_children", str(folder)], stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env, cwd=root, start_new_session=True).pid


def hand_over(store: WorkspaceStore, folder: Path) -> bool:
    """Give the smaller chats this process opened, and those nobody runs any more, to the folder's runner."""
    from rat.agent_mail import has_pending

    known = subchat.load_links(store, folder)
    if above := next((link["above"] for link in known.values() if link.get("above")), ""):
        return hand_over(store, Path(above))  # a copy in which a chat opened from Projects works: one runner for them all
    if not known and not has_pending(store, folder):
        return False
    with editing(store, folder) as links:
        if not _unfinished(store, links, folder):
            return False
        fp = _pid_file(store, folder)
        pid = host_of(str(fp))[0]
        if not pid:
            pid = _start(folder)
            write_pid_file(fp, pid)
        _give(links, pid)
        for link in links.values():
            if link.get("in") and not link.get("told"):
                with editing(store, Path(link["in"])) as below:
                    _give(below, pid)
    return True


def _give(links: Links, pid: int) -> None:
    for link in links.values():
        if by_agent(link) and not link.get("told") and is_mine(link):
            link.update(owner=pid, boot=jobs._boot_time())


def drop_orphans(store: WorkspaceStore, folder: Path, chat_id: str) -> None:
    """The user writes to a chat whose turn was cut off after it had opened smaller ones: those are not started any more."""
    if not subchat.load_links(store, folder):
        return
    with editing(store, folder) as links:
        for link in links.values():
            if by_agent(link) and link["parent"] == chat_id and link["status"] == "waiting" and is_mine(link):
                link.update(status="cancelled", told=True)


def stop(store: WorkspaceStore, folder: Path, chat_id: str) -> int:
    """Stop a chat and all it opened. What has not started never does, and nobody is woken for what is stopped here.
    Returns how many chats that stopped or kept from starting."""
    kept = 0
    with editing(store, folder) as links:
        if by_agent(link := links.get(chat_id)) and link["status"] == "waiting":  # its opener hears that it never ran
            link.update(status="cancelled")
            kept = 1
        below = {c for c in links if chat_id in subchat.ancestors(links, c)}
        for cid in below:
            if by_agent(links[cid]) and not links[cid].get("told"):
                links[cid].update(told=True)
                kept += links[cid]["status"] == "waiting"
                if links[cid]["status"] in ("waiting", "running", "open"):
                    links[cid]["status"] = "cancelled"
        copies = {c: Path(links[c]["in"]) for c in below if links[c].get("in")}
        above = links.get(chat_id, {}).get("above")
    if above:
        with editing(store, Path(above)) as over:
            if (link := over.get(chat_id)) and link["status"] == "waiting":
                link.update(status="cancelled")
                kept += 1
    turns = [t for t in live_turns(store.cfg.state_dir / "turns")
             if t.chat_id in {chat_id, *below} and Path(t.project_dir).resolve() == folder.resolve()]
    for turn in turns:
        if pid := host_of(turn.pid_path)[0]:
            _signal_host(pid)
    stopped = len(turns) + kept + sum(stop(store, copy, cid) for cid, copy in copies.items())
    if copies and not turns:
        with editing(store, folder) as links:
            across.tidy(links)
    return stopped


def run_until_done(store: WorkspaceStore, manager: ExecutionManager, folder: Path, poll_s: float = POLL_S) -> None:
    while True:
        while not manager.event_queue.empty():
            manager.event_queue.get_nowait()  # nobody looks at this process
        links_now = subchat.load_links(store, folder)
        need_folder = children.starts_need_folder(links_now, children.to_start(links_now))
        with try_folder(store, folder) as free:  # a web turn, a terminal or a chat of this runner may be editing here
            if free or not need_folder:
                manager.run_children(folder)
        manager.deliver_agent_mail(folder)
        if manager.working_count() == 0:
            with editing(store, folder) as links:
                if not _unfinished(store, links, folder):
                    _pid_file(store, folder).unlink(missing_ok=True)
                    return
        time.sleep(poll_s)


def main(argv: list[str]) -> int:
    from rat.config import load_config
    from rat.engine import WakeupEngine
    from rat.session import SessionManager

    folder = Path(argv[0]).resolve()
    engine = WakeupEngine(load_config())
    try:
        run_until_done(engine.store, ExecutionManager(engine, SessionManager(engine.store), hosts=True), folder)
    except Exception as exc:
        warn("desk_children: the smaller chats of %s stopped: %s", folder, exc)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
