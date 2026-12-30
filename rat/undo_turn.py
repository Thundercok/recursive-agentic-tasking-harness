"""Undo the last turn of a chat: the files it changed go back to what they were, other changes stay."""
from __future__ import annotations

import re
from pathlib import Path

from rat.desk_turn import place
from rat.folder_lock import try_folder
from rat.store import WorkspaceStore
from rat.turn_spec import live_turns
from rat.worktree import repo_toplevel, undo_patch

_CUT = re.compile(r"\[diff cut: whole diff in ([^\]]+)\]")
_FILE = re.compile(r"(?m)^diff --git a/.* b/(.*)$")


def last_change(store: WorkspaceStore, folder: Path, chat_id: str) -> tuple[str, str]:
    """(whole diff of the chat's last turn, "") or ("", why there is none)."""
    turns = store.load_turns(folder, chat_id=chat_id, limit=1)
    diff = turns[-1].change if turns else ""
    if not diff.strip():
        cleaned = turns and turns[-1].raw_path and not Path(turns[-1].raw_path).is_file()
        return "", "the raw log was cleaned" if cleaned else "the last turn changed no files"
    if cut := _CUT.search(diff):
        whole = Path(cut.group(1).strip())
        if not whole.is_file():
            return "", "the raw log was cleaned"
        diff = whole.read_text(encoding="utf-8", errors="surrogateescape")
    return diff, ""


def undo_last(store: WorkspaceStore, project: str, chat_id: str) -> dict:
    """What the web app's Undo does. All of the turn's files go back, or none."""
    def no(message: str) -> dict:
        return {"ok": False, "files": [], "message": message}

    try:
        folder = place(store, store.load_state(), project, chat_id)
    except ValueError as exc:
        return no(str(exc))
    busy = "An agent is still working in this folder. Undo when it has finished."
    if any(not t.use_worktree and Path(t.project_dir).resolve() == folder.resolve() for t in live_turns(store.cfg.state_dir / "turns")):
        return no(busy)
    with try_folder(store, folder.resolve()) as free:  # a web app turn holds this lock and writes no turn spec
        return _undo(folder, store, chat_id) if free else no(busy)


def _undo(folder: Path, store: WorkspaceStore, chat_id: str) -> dict:
    def no(message: str) -> dict:
        return {"ok": False, "files": [], "message": message}

    diff, why = last_change(store, folder, chat_id)
    if not diff:
        return no(f"Nothing to undo: {why}.")
    root = repo_toplevel(folder)
    if root is None:
        return no("Undo needs a git repository, and this folder is not one.")
    if not undo_patch(root, diff)[0]:
        return no("These files changed since then, so nothing was undone.")
    ok, message = undo_patch(root, diff, apply=True)
    return {"ok": True, "files": _FILE.findall(diff), "message": ""} if ok else no(f"Undo failed: {message}")
