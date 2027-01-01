"""One chat turn started from the web app.

A chat is answered where it works: often a worktree of its repo, not the repo's main folder. In one folder the turns
run one after the other, like the terminal's queue, or two agents would edit the same files at once."""
from __future__ import annotations

import json
import os
import shutil
import signal
import sys
import threading
import uuid
from contextlib import contextmanager
from collections.abc import Callable, Iterable
from dataclasses import replace
from pathlib import Path
from typing import Any

from rat import across, children, desk_children, desk_family, jobs
from rat.application import RatApplication
from rat.ask import parse_ask
from rat.automode import AUTO, resolve_mode
from rat.board import NO_PROJECT, extra_session_dirs_for_repo, find_project, repo_member_dirs
from rat.config import load_config
from rat.engine import WakeupEngine
from rat.execution_contracts import ExecutionEvent, ExecutionRequest
from rat.folder_lock import folder_to_itself
from rat.log import warn
from rat.order import offers_order, order_line
from rat.runtime import deliver_subchat_result
from rat.session import SessionConfig, SessionManager
from rat.store import SessionTurn, WakeupState, WorkspaceStore, last_answered
from rat.turn_spec import TurnSpec, spec_path_for, write_pid_file

Emit = Callable[[str, dict[str, Any]], None]


def _folder_of_chat(store: WorkspaceStore, folders: Iterable[Path], chat_id: str) -> Path | None:
    """The folder whose sessions hold this chat; the one used last when two do (every folder can have a "default")."""
    files = [(f, store._chat_file(f, chat_id)) for f in folders]
    held = [(fp.stat().st_mtime_ns, f) for f, fp in files if fp.is_file()]
    return max(held, key=lambda h: h[0])[1] if held else None


def place(store: WorkspaceStore, state: WakeupState, project: str, chat_id: str, beside: Iterable[str] = ()) -> Path:
    """Where a turn of `chat_id` runs. A new chat goes where the chats it follows (`beside`) work, else to the repo."""
    if not project.strip():  # find_project would take the last project used, or the server's own folder
        raise ValueError(NO_PROJECT)
    found = find_project(state, project, Path("."), allow_archived_slugs=True, store=store)
    if found is not None and found.name == "_inbox":  # board.INBOX_DIR: its first chat makes it
        found.mkdir(parents=True, exist_ok=True)
    if found is None or not found.is_dir():
        raise ValueError(f"RAT does not know a folder for {project!r}.")
    root, members = repo_member_dirs(found, state)
    folders = [m for m in members if m.is_dir()]
    here = _folder_of_chat(store, folders, chat_id)
    if here is not None:
        return here
    main = root if root.is_dir() else found
    for sdir in extra_session_dirs_for_repo(store, root, members):  # from before the repo was moved or renamed
        new = store._chat_file(main, chat_id)  # its name is made safe: a chatId of "../../x" stays in sdir
        old = sdir / new.name
        if old.is_file():
            new.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(old, new)
            ledger = sdir / store._ledger_file(main, chat_id).name
            if ledger.is_file():
                shutil.copy2(ledger, store._ledger_file(main, chat_id))
            return main
    near = {_folder_of_chat(store, folders, c) for c in beside} - {None}
    return near.pop() if len(near) == 1 else main  # type: ignore[return-value]


def spell_out(store: WorkspaceStore, folder: Path, chat_id: str, prompt: str) -> str:
    """The web app's 1/2/0 as the terminal would send them: the option's own words, or the go-on order."""
    if prompt.strip() not in set("0123456789"):
        return prompt
    last = last_answered(lambda n: store.load_turns(folder, chat_id=chat_id, limit=n))
    ask = parse_ask(last[-1].response)[1] if last else None
    n = int(prompt)
    if n == 0:
        return order_line() if offers_order(ask) else prompt
    return ask.options[n - 1] if ask is not None and n <= len(ask.options) else prompt


@contextmanager
def visible_desk_turn(store: WorkspaceStore, turn: ExecutionRequest):
    """Register the web subprocess just like a terminal turn, while it holds the folder lock."""
    root = store.cfg.state_dir / "turns"
    root.mkdir(parents=True, exist_ok=True)
    base = root / f"desk-{uuid.uuid4().hex}"
    events, pid = base.with_suffix(".events.jsonl"), base.with_suffix(".pid.json")
    spec = TurnSpec(project_dir=str(turn.workdir), chat_id=turn.chat_id or "", prompt=turn.prompt,
                    config={"agent": turn.pinned_agent, "model": turn.model, "mode": turn.mode,
                            "effort": turn.effort}, use_worktree=turn.use_worktree,
                    events_path=str(events), pid_path=str(pid))
    path = spec_path_for(spec)
    spec.save(path)
    try:
        write_pid_file(pid)
        yield
    finally:
        for file in (pid, path, events):
            try:
                file.unlink(missing_ok=True)
            except OSError:
                pass  # an expired PID marker cannot make a completed turn fail


def _title_of(store: WorkspaceStore, folder: Path, chat_id: str) -> str:
    return store._load_titles(folder).get(chat_id, chat_id).lstrip("↳ ")


def run_turn(store: WorkspaceStore, engine: Any, request: dict[str, Any], emit: Emit,
             cancel: threading.Event | None = None) -> dict[str, Any]:
    """Run the turn and return its outcome. `request`: project, prompt, chatId, title, agent, model, effort, mode,
    beside (chat ids), worktree (run in a copy; its diff waits for /apply). `cancel` stops the turn the way the
    terminal's ^C does: the turn ends "cancelled" and is stored with the files it changed, so /undo can revert them.
    When the turn ends, the same process runs the smaller chats it opened, and the chat again with their results
    (rat.desk_family); nothing of them is left to start later."""
    state = store.load_state()
    text = {k: str(request.get(k) or "").strip() for k in ("project", "chatId", "title", "agent", "model", "effort", "mode")}
    chat_id, beside = text["chatId"], [str(c) for c in request.get("beside") or []]
    folder = place(store, state, text["project"], chat_id, beside).resolve()
    if not chat_id:
        chat_id = store.create_chat(folder, state, title=text["title"] or None)
    elif store.is_archived(folder, chat_id):
        store.unarchive_chat(folder, chat_id, state)
    prompt = spell_out(store, folder, chat_id, str(request.get("prompt") or ""))
    store.ensure_chat(folder, chat_id, text["title"] or prompt)
    emit("chat_id", {"chatId": chat_id, "workdir": str(folder)})
    chosen = SessionManager(store, state).get_config(folder, chat_id)  # what the user set for this chat in the terminal
    eff_agent = None if text["agent"] == "auto" else text["agent"] or chosen.agent
    # Do not carry an old agent's model (e.g. Claude's "sonnet") onto a different pinned lane.
    eff_model = text["model"] or (chosen.model if text["agent"] != "auto" and eff_agent == chosen.agent else None)
    copy = bool(request.get("worktree"))
    turn = ExecutionRequest(
        operation="chat_turn", prompt=prompt, workdir=folder, chat_id=chat_id, state=state,
        pinned_agent=eff_agent, model=eff_model,
        effort=text["effort"] or chosen.effort, mode=resolve_mode(prompt, text["mode"] or chosen.mode), use_worktree=copy,
        cancel_event=cancel,
    )

    def stopped() -> bool:
        return cancel is not None and cancel.is_set()

    def one(turn: ExecutionRequest, title: str, *, first: bool, quiet: bool = False) -> dict[str, Any]:
        """One turn in this folder. `first`: the turn the page asked for, which starts a new request of the user."""
        if stopped():  # stopped while it waited for the folder: nothing ran
            return {"ok": True, "chatId": turn.chat_id, "workdir": str(folder), "refused": False, "cancelled": True}
        # Read again: the turn this one waited for has stored its thread, and this one goes on in it.
        now = replace(turn, state=store.load_state())
        sessions = SessionManager(store, now.state)
        if first:
            desk_children.drop_orphans(store, folder, chat_id)
            children.new_request(store, folder, chat_id, prompt)
        edits: list[str] = []

        def on_event(ev: ExecutionEvent) -> None:
            if ev.type == "tool" and ev.data.get("verb") in ("edit", "write"):
                edits.append(str(ev.data.get("detail") or ""))
            if not quiet:  # a smaller chat's words stay in its own chat, off the page of the one that opened it
                emit(ev.type, ev.data)

        try:
            done = RatApplication(engine).execute(now, on_event=on_event)
        except BaseException as exc:
            deliver_subchat_result(store, folder, turn.chat_id or "", title, None, str(exc) or type(exc).__name__,
                                   not isinstance(exc, Exception))
            raise
        out = done.native_result
        try:  # the turn is stored: a failure in what follows must not report it as failed (as in runtime)
            deliver_subchat_result(store, folder, turn.chat_id or "", title, out, None)
            # A turn in a copy does not run its smaller chats itself: the folder's runner does (rat.desk_children).
            if copy and desk_children.hand_over(store, folder):  # they, and this chat when it goes on, work as this turn did
                sessions.set_config(folder, chat_id, replace(chosen, agent=turn.pinned_agent, model=turn.model,
                                                             effort=turn.effort, mode=turn.mode), as_default=False)
        except Exception as exc:
            warn("desk turn: smaller chats of %s not handed on: %s", turn.chat_id, exc)
        if out is not None and out.worktree_path is not None and out.result.diff.strip():
            sessions.set_last_worktree(folder, turn.chat_id or "", out.worktree_path, out.worktree_branch or "", out.result.diff)
        last = store.load_turns(folder, chat_id=turn.chat_id, limit=1)
        try:
            if edits and across.holds_projects(store, folder) and (names := across.edited_from_above(folder, edits)):
                store.append_turn(folder, SessionTurn.make("rat", f"{across.DIRECT_HEAD} {', '.join(names)}", "", "ok"),
                                  chat_id=turn.chat_id)
        except Exception as exc:
            warn("desk turn: projects edited from above not noted for %s: %s", turn.chat_id, exc)
        refused = bool(last) and last[-1].refused
        return {"ok": True, "chatId": turn.chat_id, "workdir": str(folder), "refused": refused, **done.payload}

    def in_folder(turn: ExecutionRequest, title: str, *, first: bool, quiet: bool = False) -> dict[str, Any]:
        with folder_to_itself(store, folder, lambda: emit("queued", {"workdir": str(folder)})):
            with visible_desk_turn(store, turn):
                return one(turn, title, first=first, quiet=quiet)

    if copy:
        with visible_desk_turn(store, turn):
            return one(turn, text["title"] or chat_id, first=True)

    try:
        out = in_folder(turn, text["title"] or chat_id, first=True)
        if out.get("cancelled") or stopped():
            desk_family.drop_waiting(store, folder, chat_id)
            return out
        if out["refused"]:
            desk_family.drop_waiting(store, folder, chat_id)
            return out
        mode = text["mode"] or chosen.mode
        config = SessionConfig(eff_agent, eff_model, mode, text["effort"] or chosen.effort)

        def step(s: desk_family.Step) -> bool:
            nonlocal out
            if stopped():
                return False
            emit("family", {"chatId": s.chat_id, "name": s.name, "wakes": s.wakes, "ended": s.ended, "total": s.total})
            of_child = replace(config, mode="build") if config.mode == AUTO else config
            sessions = SessionManager(store, store.load_state())
            if not s.wakes:
                sessions.set_config(folder, s.chat_id, of_child, as_default=False)
            child = replace(turn, prompt=s.prompt, chat_id=s.chat_id, pinned_agent=of_child.agent, model=of_child.model,
                            effort=of_child.effort, mode=resolve_mode(s.prompt, of_child.mode), use_worktree=False)
            done = in_folder(child, _title_of(store, folder, s.chat_id), first=False, quiet=s.chat_id != chat_id)
            if s.chat_id == chat_id:
                out = done
            return not done["refused"] and not done.get("cancelled") and not stopped()

        desk_family.run(store, folder, chat_id, step)
        if stopped():
            desk_family.drop_waiting(store, folder, chat_id)
        return out
    except BaseException:  # the page was closed: nothing of this request is left to start later
        desk_family.drop_waiting(store, folder, chat_id)
        raise

def main() -> None:
    """Reads the request on stdin; prints one line per event and the outcome last (server/ratCoreExecutors.ts)."""
    lock = threading.Lock()

    def emit(kind: str, data: dict[str, Any]) -> None:
        with lock:
            print("__RAT_EVENT__" + json.dumps(ExecutionEvent(kind, data).to_dict(), ensure_ascii=False), flush=True)

    jobs.OWNER_PID = os.getpid()  # tells the agent that smaller chats it opens will be run (rat.children)
    # The server stops a turn with SIGTERM to its process group (server/childGroups.ts killGroup), SIGKILL 2 s later.
    # Without a handler Python died at once: the agent's edits stayed, but no turn was stored, so /undo had nothing.
    # As in rat/turn_host.py, the signal cancels the turn instead, and the turn is stored with what it changed.
    cancel = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: cancel.set())
    try:
        cfg = load_config()
        out = run_turn(WorkspaceStore(cfg), WakeupEngine(cfg), json.loads(sys.stdin.read() or "{}"), emit, cancel)
    except Exception as exc:
        out = {"ok": False, "error": str(exc) or type(exc).__name__}
    print(json.dumps(out, ensure_ascii=False), flush=True)


def main_stop() -> None:
    """Stops a chat that no page listens to: one its runner or a terminal runs, with all it opened. Request on stdin."""
    request = json.loads(sys.stdin.read() or "{}")
    store = WorkspaceStore(load_config())
    chat_id = str(request.get("chatId") or "")
    try:
        folder = place(store, store.load_state(), str(request.get("project") or ""), chat_id).resolve()
    except ValueError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return
    print(json.dumps({"ok": True, "stopped": desk_children.stop(store, folder, chat_id)}))
