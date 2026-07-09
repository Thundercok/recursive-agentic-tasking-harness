"""Parallel /sub and /brainstorm calls (and status updates from finished workers) must not drop links or titles."""
from __future__ import annotations

import threading
from pathlib import Path

from rat import subchat
from rat.config import WakeupConfig
from rat.store import WorkspaceStore


def test_parallel_subchats_keep_every_link_and_title(tmp_path: Path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    made: list[str] = []
    lock = threading.Lock()

    def work(n: int) -> None:
        for i in range(15):
            if i % 3 == 2:
                sid = subchat.create_brainstorm_chat(store, proj, "c-main", f"idea {n}-{i}")
            else:
                sid = subchat.create_subchat(store, proj, "c-main", f"task {n}-{i}")
                subchat.set_status(store, proj, sid, "done")
            with lock:
                made.append(sid)

    ts = [threading.Thread(target=work, args=(n,)) for n in range(6)]
    [t.start() for t in ts]
    [t.join() for t in ts]

    links = subchat.load_links(store, proj)
    assert len(made) == 90
    assert sorted(links) == sorted(made)
    assert all(v["status"] == "done" for k, v in links.items() if v["kind"] == "sub")
    titles = store._load_titles(proj)
    assert all(sid in titles for sid in made)
