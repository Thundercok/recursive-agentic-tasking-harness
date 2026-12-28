"""The one next thing Enter does on an empty prompt: fix a red check, commit, push, or go to the chat that waits.

`next_action` is the whole choice: state in, action out, nothing read. `read_state` reads that state from the check
results, git and the unread chats, never from what the agent wrote. What it cannot prove it leaves out, and the prompt
then shows its normal line."""
from __future__ import annotations

import re
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

from rat.log import warn
from rat.order import goal_of
from rat.pastes import collapse
from rat.prompting import check_fix_prompt
from rat.secret_guard import find_secrets
from rat.session import SessionManager, session_key
from rat.store import SessionTurn, WorkspaceStore, project_slug
from rat.verifier import CheckResult
from rat.worktree import BranchState, _git, branch_state, git_toplevel, list_untracked_files, snapshot_tree

PUSH_LINE = "!git push"
REREAD_S = 30.0  # nothing tells the prompt about a commit made in another window
SETTLE_S = 0.4  # an Enter pressed in the instant a line appears was not meant for it
TITLE_COLS, SUBJECT_COLS = 24, 72
WAITS = {"asks": "it asks you something", "blocked": "it needs your OK", "failed": "it failed",
         "check": "its check is red"}  # the unread chats that need the user, most urgent first


@dataclass(frozen=True)
class Waiting:
    project: str
    chat_id: str
    title: str
    kind: str  # a key of WAITS


@dataclass(frozen=True)
class State:
    check: Literal["red", "green", ""] = ""  # on exactly the files as they are now; "" is not known
    files: tuple[str, ...] = ()  # uncommitted, and all of the change is this chat's
    branch: BranchState | None = None
    waiting: Waiting | None = None


@dataclass(frozen=True)
class NextAction:
    kind: Literal["fix", "commit", "push", "jump"]
    text: str
    files: tuple[str, ...] = ()
    project: str = ""
    chat_id: str = ""


def _count(n: int, what: str) -> str:
    return f"{n} {what}{'' if n == 1 else 's'}"


def next_action(state: State) -> NextAction | None:
    """The most urgent thing to do, or None."""
    if state.check == "red":
        return NextAction("fix", "⏎ fix the red check")
    if state.check == "green" and state.files:
        return NextAction("commit", f"⏎ commit {_count(len(state.files), 'file')} · check green", files=state.files)
    br = state.branch
    # a plain `git push` refuses a branch whose upstream has another name, and that upstream is often main
    if br is not None and br.only_ahead and br.upstream.partition("/")[2] == br.head:
        return NextAction("push", f"⏎ push {_count(br.ahead, 'commit')} to {br.upstream}")
    if state.waiting is not None:
        w = state.waiting
        title = w.title if len(w.title) <= TITLE_COLS else w.title[: TITLE_COLS - 1].rstrip() + "…"
        return NextAction("jump", f'⏎ go to "{title}" · {WAITS[w.kind]}', project=w.project, chat_id=w.chat_id)
    return None


# ── reading the state ───────────────────────────────────────────────────────

def read_state(store: WorkspaceStore, sessions: SessionManager, workdir: Path, chat_id: str,
               busy: Callable[[str], bool]) -> State:
    """The state for the chat on screen. `busy`: is a turn running in the chat with this session key?"""
    waiting = _waiting_chat(store, sessions, workdir, chat_id, busy)
    branch = branch_state(workdir)
    if branch is None:
        return State(waiting=waiting)
    turns = store.load_turns(workdir, chat_id=chat_id)
    judged = next((t for t in reversed(turns) if t.check_passed is not None or t.diff.strip()), None)
    was_red = judged is not None and judged.check_passed is False
    if judged is None or not (was_red or branch.dirty):
        return State(branch=branch, waiting=waiting)
    tree = snapshot_tree(workdir) or ""
    kept = store.check_on_tree(workdir, store.get_check_cmd(workdir) or "", tree)
    green = kept is not None and kept["exit_code"] == 0
    red = kept is not None and not green and was_red  # red without this chat's doing is not its next step
    files = chat_files(workdir, turns, tree) if green and branch.dirty and branch.head else ()
    return State("green" if green else "red" if red else "", files, branch, waiting)


def _waiting_chat(store: WorkspaceStore, sessions: SessionManager, workdir: Path, chat_id: str,
                  busy: Callable[[str], bool]) -> Waiting | None:
    unread = sessions.unread_items(current_project=workdir, exclude_chat=session_key(workdir, chat_id))
    for _, kind, skey in sorted((u for u in unread if u[1] in WAITS), key=lambda u: list(WAITS).index(u[1])):
        slug, _, cid = skey.rpartition(":")
        folder = next((p for p in (workdir.resolve(), *store.discover_projects(sessions.state)) if project_slug(p.resolve()) == slug), None)
        if folder is not None and folder.is_dir() and not busy(skey):
            return Waiting(str(folder), cid, " ".join(store.get_chat_title(folder, cid).split()), kind)
    return None


_INDEX_RE = re.compile(r"^index ([0-9a-f]+)\.\.([0-9a-f]+)", re.M)
_CUT_RE = re.compile(r"^(?:\[diff cut: |\.\.\. \(diff truncated at )", re.M)  # a stored diff that does not name every file
_RENAME_RE = re.compile(r"^rename (?:from|to) (.+)$", re.M)


def _edits(diff: str) -> list[tuple[str, str, str]]:
    """(path, blob before, blob after) for each file in `diff`; no blobs when they are not known (a rename)."""
    out = []
    for part in re.split(r"(?m)^(?=diff --git )", diff):
        if not part.startswith("diff --git a/"):
            continue
        head = re.split(r"(?m)^@@ ", part, maxsplit=1)[0]
        renamed = _RENAME_RE.findall(head)
        if renamed:
            out += [(path, "", "") for path in renamed]
            continue
        names = head.split("\n", 1)[0][len("diff --git a/"):]
        blobs = _INDEX_RE.search(head)
        out.append((names[: (len(names) - 3) // 2], *(blobs.groups() if blobs else ("", ""))))  # "X b/X"
    return out


def _same(a: str, b: str) -> bool:
    """Is it the same blob? A diff shortens its hashes."""
    return bool(a and b) and (a.startswith(b) or b.startswith(a))


def chat_files(workdir: Path, turns: Sequence[SessionTurn], tree: str) -> tuple[str, ...]:
    """The files changed between HEAD and `tree` by this chat alone: its recorded edits lead from the one version to the
    other. () when it shares one of them with a hand edit or another chat: a commit by name would take that work too."""
    raw = _git(workdir, "diff-tree", "-r", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-relative", "HEAD", tree)
    if raw.returncode != 0:
        return ()
    edits: dict[str, list[tuple[str, str]]] = {}
    for t in turns:
        for diff in {t.diff, t.turn_diff or ""}:
            for path, before, after in _edits(diff):
                edits.setdefault(path, []).append((before, after))
    cut = any(_CUT_RE.search(t.diff) for t in turns)
    mine = []
    fields = raw.stdout.split("\0")
    for info, path in zip(fields[::2], fields[1::2]):
        if path not in edits:
            if cut:
                return ()
            continue
        old, new = info.split()[2:4]
        steps, reached = edits[path], {old}
        while more := {b for a, b in steps if any(_same(a, r) for r in reached)} - reached:
            reached |= more
        if any(_same(new, r) for r in reached):
            mine.append(path)
        elif len(reached) > 1 or any(not b or _same(b, new) for _, b in steps):
            return ()
        # else: the chat's edits are in HEAD already, and what changed since is not its work
    return tuple(mine)


def read_next(store: WorkspaceStore, sessions: SessionManager, workdir: Path, chat_id: str,
              busy: Callable[[str], bool]) -> NextAction | None:
    return next_action(read_state(store, sessions, workdir, chat_id, busy))


class Watch:
    """The action one prompt shows. Reading takes ~0.2 s of git, so a thread does it and the prompt never waits."""

    def __init__(self, read: Callable[[], NextAction | None]) -> None:
        self.action: NextAction | None = None
        self._read = read
        self._key: object = None
        self._read_at = self._shown_at = float("-inf")
        self._thread: threading.Thread | None = None
        self._found: list[NextAction | None] = []

    def tick(self, key: object) -> bool:
        """Call often. Reads again when `key` changed or the last read is old. True when there is a new action to draw."""
        now = time.monotonic()
        if self._thread is None and (key != self._key or now - self._read_at > REREAD_S):
            self._key, self._read_at = key, now
            self._thread = threading.Thread(target=self._work, name="rat-next-action", daemon=True)
            self._thread.start()
        if self._thread is None or self._thread.is_alive():
            return False
        self._thread = None
        action = self._found.pop()
        if action == self.action:
            return False
        self.action, self._shown_at = action, now
        return True

    def forget(self) -> None:
        """A turn runs here: whatever was read before it is old."""
        self.action, self._key = None, None

    def settled(self) -> bool:
        return self.action is not None and time.monotonic() - self._shown_at >= SETTLE_S

    def _work(self) -> None:
        try:
            self._found.append(self._read())
        except Exception as exc:
            warn("next action: %s", exc, once="next_action:watch")
            self._found.append(None)


# ── doing it ────────────────────────────────────────────────────────────────

def fix_prompt(store: WorkspaceStore, workdir: Path) -> str:
    """What the check said about the files as they are now, as the same request a turn sends itself."""
    cmd = store.get_check_cmd(workdir) or ""
    kept = store.check_on_tree(workdir, cmd, snapshot_tree(workdir) or "") or {}
    return check_fix_prompt(CheckResult(cmd, int(kept.get("exit_code") or 1), 0.0, str(kept.get("tail") or "")))


def commit_message(turns: Sequence[SessionTurn], title: str) -> str:
    """The user's own request behind the last change, as one line; the chat's title when there is none to show."""
    end = next((n for n in range(len(turns), 0, -1) if turns[n - 1].diff.strip()), 0)
    # without the last reply: its question may name the next request, which is not what was done
    goal = goal_of([*turns[: end - 1], replace(turns[end - 1], response="")]) if end else ""
    for text in (goal, title):
        line = next((" ".join(ln.split()) for ln in collapse(text).splitlines() if ln.strip()), "")
        if line and not find_secrets(text):
            return line if len(line) <= SUBJECT_COLS else line[: SUBJECT_COLS - 1].rsplit(" ", 1)[0] + "…"
    return "Update files"


def commit_files(workdir: Path, files: Sequence[str], message: str) -> tuple[bool, str]:
    """Commit `files` (named from the repo's top) and nothing else, also when more is staged. (done, git's words)."""
    top = git_toplevel(workdir)
    if top is None or not files:
        return False, "nothing to commit"
    new = sorted(list_untracked_files(top) & set(files))
    if new and (added := _git(top, "--literal-pathspecs", "add", "--", *new)).returncode != 0:
        return False, added.stderr.strip()
    done = _git(top, "--literal-pathspecs", "commit", "-q", "-m", message, "--only", "--", *files)
    if done.returncode != 0:
        if new:
            _git(top, "--literal-pathspecs", "reset", "-q", "--", *new)
        return False, (done.stderr.strip() or done.stdout.strip())
    return True, _git(top, "log", "-1", "--format=%h %s").stdout.strip()
