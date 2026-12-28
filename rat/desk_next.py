"""The web app's "next thing" button: which chat of which repo `rat.next_action` is asked about, and doing the answer.

The rules are `next_action`'s, the same as the terminal's Enter. The terminal has one chat on screen; the web app shows
every chat of every repo, so this module looks through them, the open repo first."""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import time
from collections.abc import Iterator
from dataclasses import dataclass, replace
from pathlib import Path

from rat.board import find_project, group_projects_by_repo, known_projects, main_repo_root
from rat.coupling import epoch
from rat.next_action import NextAction, State, Waiting, commit_files, commit_message, fix_prompt, next_action, read_state
from rat.session import SessionManager
from rat.store import WakeupState, WorkspaceStore
from rat.turn_spec import live_turns
from rat.worktree import _git, branch_state

ORDER = ("fix", "commit", "push", "jump")  # most urgent first, as in next_action
RECENT_S = 24 * 3600  # an older unpushed commit, or an older chat's red check, was left that way on purpose
CHATS_PER_FOLDER = 4
PUSH_TIMEOUT_S = 90


@dataclass(frozen=True)
class DeskAction:
    act: NextAction
    root: Path  # the repo the web app shows it under
    folder: Path  # where it is done: the repo or one of its worktrees
    chat_id: str = ""
    title: str = ""
    head: str = ""
    ahead: int = 0
    upstream: str = ""

    @property
    def key(self) -> str:
        """Changes when anything the user was shown changes, so a stale click does nothing."""
        seen = [self.act.kind, str(self.folder), self.chat_id, self.act.files, self.head, self.ahead, self.upstream]
        return hashlib.sha256(json.dumps(seen).encode()).hexdigest()[:16]


def _recent(folder: Path, now: float) -> bool:
    out = _git(folder, "log", "-1", "--format=%ct")
    return out.returncode == 0 and out.stdout.strip().isdigit() and now - int(out.stdout) < RECENT_S


def _of_folder(store: WorkspaceStore, sessions: SessionManager, root: Path, folder: Path, now: float) -> Iterator[DeskAction]:
    """What can be done with the files and the branch of one folder that no turn runs in."""
    branch = branch_state(folder)
    if branch is None:
        return
    head = _git(folder, "rev-parse", "HEAD").stdout.strip()
    push_ok = branch.only_ahead and _recent(folder, now)
    chats = [c for c in store.list_chats(folder) if c.turns and now - epoch(c.updated_at) < RECENT_S][:CHATS_PER_FOLDER]
    for c in chats:
        if sessions.get_last_worktree(folder, c.chat_id) is not None:
            continue  # its background diff still waits for /apply
        state = read_state(store, sessions, folder, c.chat_id, lambda _skey: False)
        act = next_action(replace(state, waiting=None, branch=None))
        # a turn started from the web app runs in the repo's main folder, so a red worktree is not fixed from there
        if act is not None and (act.kind != "fix" or folder == root):
            yield DeskAction(act, root, folder, c.chat_id, c.title, head)
    act = next_action(State(branch=branch)) if push_ok else None
    if act is not None:
        yield DeskAction(act, root, folder, head=head, ahead=branch.ahead, upstream=branch.upstream)


def _of_repo(store: WorkspaceStore, sessions: SessionManager, root: Path, folders: list[Path],
             running: set[tuple[Path, str]], now: float) -> DeskAction | None:
    found: list[DeskAction] = []
    waiting = []
    queued = {str(q.get("chat_id") or "") for q in sessions.state.queued_messages or []}
    for folder in folders:
        if not folder.is_dir():
            continue
        if not any(f == folder for f, _ in running):
            found.extend(_of_folder(store, sessions, root, folder, now))
        waiting += [(epoch(c.updated_at), folder, c) for c in store.list_chats(folder)
                    if c.asks and (folder, c.chat_id) not in running and c.chat_id not in queued]
    if waiting:
        _, folder, c = min(waiting, key=lambda w: w[0])  # the longest wait, as in the web app's own list
        act = next_action(State(waiting=Waiting(str(folder), c.chat_id, c.title or c.chat_id, "asks")))
        assert act is not None
        found.append(DeskAction(act, root, folder, c.chat_id, c.title or c.chat_id))
    return min(found, key=lambda d: ORDER.index(d.act.kind), default=None)


def find_next(store: WorkspaceStore, state: WakeupState, open_repo: str = "", now: float | None = None,
              only_open: bool = False) -> DeskAction | None:
    """The most urgent thing in the open repo, else in the others."""
    now = now or time.time()
    sessions = SessionManager(store, state)
    turns = list(live_turns(store.cfg.state_dir / "turns"))
    running = {(Path(t.project_dir).resolve(), t.chat_id) for t in turns if t.project_dir}
    repos = group_projects_by_repo(known_projects(state))
    opened = find_project(state, open_repo, Path(".")) if open_repo else None
    first = main_repo_root(opened) if opened is not None else None
    if first in repos:
        here = _of_repo(store, sessions, first, repos[first], running, now)
        if here is not None or only_open:
            return here
    if only_open:
        return None
    others = (_of_repo(store, sessions, root, folders, running, now)
              for root, folders in repos.items() if root != first and root.is_dir())
    return min((d for d in others if d is not None), key=lambda d: ORDER.index(d.act.kind), default=None)


def as_json(store: WorkspaceStore, found: DeskAction | None) -> dict | None:
    """What the web app shows. A chat that asks is called "answer" there."""
    if found is None:
        return None
    kind = "answer" if found.act.kind == "jump" else found.act.kind
    out: dict = {"key": found.key, "kind": kind, "repo": found.root.name, "folder": str(found.folder),
                 "chatId": found.chat_id, "title": found.title}
    if kind == "fix":
        out["prompt"] = fix_prompt(store, found.folder)
    elif kind == "commit":
        out["files"] = list(found.act.files)
    elif kind == "push":
        out |= {"ahead": found.ahead, "upstream": found.upstream, "command": "git push"}
    return out


def do_next(store: WorkspaceStore, state: WakeupState, repo: str, key: str, confirmed: bool = False) -> dict:
    """Commit or push what the button showed. The state is read again: `key` must still be the next thing in `repo`."""
    found = find_next(store, state, repo, only_open=True)
    if found is None or found.key != key:
        return {"ok": False, "changed": True, "error": "Something changed since the button was drawn, so nothing was done."}
    if found.act.kind == "commit":
        turns = store.load_turns(found.folder, chat_id=found.chat_id)
        done, said = commit_files(found.folder, found.act.files, commit_message(turns, found.title))
        return {"ok": done, "said": said} if done else {"ok": False, "error": f"Not committed: {said}"}
    if found.act.kind == "push":
        if not confirmed:
            return {"ok": False, "error": "A push has to be confirmed first."}
        return _push(found.folder)
    return {"ok": False, "error": f"The server does not do {found.act.kind!r}."}


def _push(folder: Path) -> dict:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}  # no terminal here: a login question would hang
    try:
        done = subprocess.run(["git", "push"], cwd=folder, env=env, capture_output=True, text=True,
                              stdin=subprocess.DEVNULL, timeout=PUSH_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": f"git push did not finish in {PUSH_TIMEOUT_S} s."}
    lines = [ln.strip() for ln in (done.stderr or done.stdout).splitlines() if ln.strip()]
    said = lines[-1] if lines else ""
    return {"ok": True, "said": said} if done.returncode == 0 else {"ok": False, "error": f"Not pushed: {said or 'git gave no reason'}"}
