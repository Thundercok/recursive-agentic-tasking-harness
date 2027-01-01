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
import time
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from rat import children, desk_family, jobs
from rat.application import RatApplication
from rat.ask import parse_ask
from rat.automode import AUTO, resolve_mode
from rat.board import extra_session_dirs_for_repo, find_project, repo_member_dirs
from rat.config import load_config
from rat.engine import WakeupEngine
from rat.execution_contracts import ExecutionEvent, ExecutionRequest
from rat.order import offers_order, order_line
from rat.runtime import deliver_subchat_result
from rat.session import SessionConfig, SessionManager
from rat.store import WakeupState, WorkspaceStore, last_answered, project_slug
from rat.turn_spec import live_turns

try:
    import fcntl
except ImportError:  # Windows: no lock, the turns are not queued there
    fcntl = None  # type: ignore[assignment]

Emit = Callable[[str, dict[str, Any]], None]
WAIT_S = 1.0


def _folder_of_chat(store: WorkspaceStore, folders: Iterable[Path], chat_id: str) -> Path | None:
    """The folder whose sessions hold this chat; the one used last when two do (every folder can have a "default")."""
    files = [(f, store._chat_file(f, chat_id)) for f in folders]
    held = [(fp.stat().st_mtime_ns, f) for f, fp in files if fp.is_file()]
    return max(held, key=lambda h: h[0])[1] if held else None


def place(store: WorkspaceStore, state: WakeupState, project: str, chat_id: str, beside: Iterable[str] = ()) -> Path:
    """Where a turn of `chat_id` runs. A new chat goes where the chats it follows (`beside`) work, else to the repo."""
    found = find_project(state, project, Path("."), allow_archived_slugs=True, store=store)
    if found is None or not found.is_dir():
        raise ValueError(f"RAT does not know a folder for {project!r}.")
    root, members = repo_member_dirs(found, state)
    folders = [m for m in members if m.is_dir()]
    here = _folder_of_chat(store, folders, chat_id)
    if here is not None:
        return here
    main = root if root.is_dir() else found
    for sdir in extra_session_dirs_for_repo(store, root, members):  # from before the repo was moved or renamed
        old = sdir / f"{chat_id}.jsonl"
        if old.is_file():
            new = store._chat_file(main, chat_id)
            new.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(old, new)
            ledger = sdir / f"{chat_id}.ledger.json"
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
def folder_to_itself(store: WorkspaceStore, folder: Path, on_wait: Callable[[], None]) -> Iterator[None]:
    """Wait until no other turn edits `folder`: one of the web app (a lock that dies with its process) or a terminal's."""
    lock_dir = store.cfg.state_dir / "desk_turns"
    lock_dir.mkdir(parents=True, exist_ok=True)
    told = False
    with open(lock_dir / f"{project_slug(folder)}.lock", "w") as fh:
        while True:
            busy = any(not t.use_worktree and Path(t.project_dir).resolve() == folder
                       for t in live_turns(store.cfg.state_dir / "turns"))
            if not busy:
                try:
                    if fcntl is not None:
                        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    pass
            if not told:
                told = True
                on_wait()
            time.sleep(WAIT_S)
        yield


def run_turn(store: WorkspaceStore, engine: Any, request: dict[str, Any], emit: Emit) -> dict[str, Any]:
    """Run the turn and return its outcome. `request`: project, prompt, chatId, title, agent, model, effort, mode,
    beside (chat ids), worktree (run in a copy; its diff waits for /apply)."""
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
    sessions = SessionManager(store, state)
    chosen = sessions.get_config(folder, chat_id)  # what the user set for this chat in the terminal
    eff_agent = text["agent"] or chosen.agent
    # Do not carry an old agent's model (e.g. Claude's "sonnet") onto a different pinned lane.
    eff_model = text["model"] or (chosen.model if eff_agent == chosen.agent else None)
    config = SessionConfig(eff_agent, eff_model, text["mode"] or chosen.mode, text["effort"] or chosen.effort)
    turns = _Turns(store, engine, sessions, state, folder, emit)
    if request.get("worktree"):
        return turns.run(chat_id, prompt, config, copy=True)
    children.new_request(store, folder, chat_id, prompt)
    try:
        out = turns.run_in_folder(chat_id, prompt, config)
        if out["refused"]:
            desk_family.drop_waiting(store, folder, chat_id)
            return out

        def step(s: desk_family.Step) -> bool:
            nonlocal out
            emit("family", {"chatId": s.chat_id, "name": s.name, "wakes": s.wakes, "ended": s.ended, "total": s.total})
            of_child = replace(config, mode="build") if config.mode == AUTO else config
            if not s.wakes:
                sessions.set_config(folder, s.chat_id, of_child, as_default=False)
            done = turns.run_in_folder(s.chat_id, s.prompt, of_child, quiet=s.chat_id != chat_id)
            if s.chat_id == chat_id:
                out = done
            return not done["refused"]

        desk_family.run(store, folder, chat_id, step)
        return out
    except BaseException:  # the page was closed or cancelled the turn: SIGTERM, see main
        desk_family.drop_waiting(store, folder, chat_id)
        raise


@dataclass(frozen=True)
class _Turns:
    """Runs turns of chats in one folder."""
    store: WorkspaceStore
    engine: Any
    sessions: SessionManager
    state: WakeupState
    folder: Path
    emit: Emit

    def run_in_folder(self, chat_id: str, prompt: str, config: SessionConfig, *, quiet: bool = False) -> dict[str, Any]:
        with folder_to_itself(self.store, self.folder, lambda: self.emit("queued", {"workdir": str(self.folder)})):
            return self.run(chat_id, prompt, config, quiet=quiet)

    def run(self, chat_id: str, prompt: str, config: SessionConfig, *, copy: bool = False, quiet: bool = False) -> dict[str, Any]:
        """One turn. `quiet`: a smaller chat's words stay in its own chat, off the page of the one that opened it."""
        turn = ExecutionRequest(
            operation="chat_turn", prompt=prompt, workdir=self.folder, chat_id=chat_id, state=self.state,
            pinned_agent=config.agent, model=config.model, effort=config.effort, mode=resolve_mode(prompt, config.mode),
            use_worktree=copy,
        )
        told = (lambda ev: None) if quiet else (lambda ev: self.emit(ev.type, ev.data))
        try:
            done = RatApplication(self.engine).execute(turn, on_event=told)
        except BaseException as exc:
            deliver_subchat_result(self.store, self.folder, chat_id, self._title(chat_id), None, str(exc) or type(exc).__name__,
                                   not isinstance(exc, Exception))
            raise
        out = done.native_result
        if out is not None and out.worktree_path is not None and out.result.diff.strip():
            self.sessions.set_last_worktree(self.folder, chat_id, out.worktree_path, out.worktree_branch or "", out.result.diff)
        deliver_subchat_result(self.store, self.folder, chat_id, self._title(chat_id), out, None)
        last = self.store.load_turns(self.folder, chat_id=chat_id, limit=1)
        refused = bool(last) and last[-1].refused
        return {"ok": True, "chatId": chat_id, "workdir": str(self.folder), "refused": refused, **done.payload}

    def _title(self, chat_id: str) -> str:
        return self.store._load_titles(self.folder).get(chat_id, chat_id).lstrip("↳ ")


def main() -> None:
    """Reads the request on stdin; prints one line per event and the outcome last (server/ratCoreExecutors.ts)."""
    lock = threading.Lock()

    def emit(kind: str, data: dict[str, Any]) -> None:
        with lock:
            print("__RAT_EVENT__" + json.dumps(ExecutionEvent(kind, data).to_dict(), ensure_ascii=False), flush=True)

    def stop(*_: object) -> None:
        raise SystemExit(143)

    try:
        signal.signal(signal.SIGTERM, stop)  # so that a closed page leaves no chat waiting to be run
        cfg, request = load_config(), json.loads(sys.stdin.read() or "{}")
        if not request.get("worktree"):  # smaller chats work in the folder, not in a copy of it
            jobs.OWNER_PID = os.getpid()
        out = run_turn(WorkspaceStore(cfg), WakeupEngine(cfg), request, emit)
    except Exception as exc:
        out = {"ok": False, "error": str(exc) or type(exc).__name__}
    print(json.dumps(out, ensure_ascii=False), flush=True)
