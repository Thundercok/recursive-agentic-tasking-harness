"""One turn at a time in a folder, or two agents edit the same files at once: for the web app's turns and for the runner of
the smaller chats they open."""
from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from rat.store import WorkspaceStore, project_slug
from rat.turn_spec import live_turns

try:
    import fcntl
except ImportError:  # Windows: no lock, the turns are not queued there
    fcntl = None  # type: ignore[assignment]

WAIT_S = 1.0


@contextmanager
def try_folder(store: WorkspaceStore, folder: Path) -> Iterator[bool]:
    """True, and the folder is held, when no turn edits it: none of the web app (a lock that dies with its process), of a
    terminal or of the smaller chats' runner."""
    lock_dir = store.cfg.state_dir / "desk_turns"
    lock_dir.mkdir(parents=True, exist_ok=True)
    with open(lock_dir / f"{project_slug(folder)}.lock", "w") as fh:
        try:
            if fcntl is not None:
                fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        # Asked with the lock held: a turn that began just before is seen
        yield not any(not t.use_worktree and Path(t.project_dir).resolve() == folder
                      for t in live_turns(store.cfg.state_dir / "turns"))


@contextmanager
def folder_to_itself(store: WorkspaceStore, folder: Path, on_wait: Callable[[], None]) -> Iterator[None]:
    """Wait until no other turn edits `folder`."""
    told = False
    while True:
        with try_folder(store, folder) as free:
            if free:
                yield
                return
        if not told:
            told = True
            on_wait()
        time.sleep(WAIT_S)
