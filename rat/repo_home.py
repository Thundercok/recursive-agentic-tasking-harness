"""The repository a folder belongs to, as the Desk names it: for the graphs' chats (chat_index) and the archive's."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from rat.board import _RENAMED_REPOS, main_repo_root, resolve_moved_repo

OTHER = "Other chats"  # a chat in no repository
_WORKTREES = (".claude", ".rat_worktrees", ".agent_p_worktrees")


@lru_cache(maxsize=4096)
def home(folder: str) -> tuple[str, str]:
    """The repository that holds this folder, as it is called now, and its top folder; ("", "") when there is none.
    A worktree counts as its repository, and a repository that is gone keeps its name."""
    p = Path(folder)
    if p.parent.name in _WORKTREES[1:] or (p.parent.name == "worktrees" and p.parent.parent.name == _WORKTREES[0]):
        above = p.parent.parent if p.parent.name in _WORKTREES else p.parent.parent.parent
        return home(str(above))[0], folder
    if (p / ".git").exists():
        return main_repo_root(p).name, folder
    if p.name in _RENAMED_REPOS or (p.parent / "_archive" / p.name).is_dir():
        now = resolve_moved_repo(p)
        return (main_repo_root(now).name if now.is_dir() else _RENAMED_REPOS.get(p.name, p.name)), folder
    if p.parent.name.lower() == "github":
        return p.name, folder
    return ("", "") if p.parent == p else home(str(p.parent))
