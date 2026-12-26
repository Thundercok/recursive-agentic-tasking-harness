"""/bg and concurrent build chats in a git repo that has no commit yet."""
from __future__ import annotations

import subprocess
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager
from rat.worktree import create_worktree


def test_worktree_in_a_repo_without_commits_explains_itself(tmp_path: Path):
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    with pytest.raises(RuntimeError, match="no commit"):
        create_worktree(tmp_path, "t1")


def test_second_build_chat_waits_in_a_repo_that_has_no_commit(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=proj, check=True)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda **k: SimpleNamespace(agent="ollama")
    m = ExecutionManager(eng, SessionManager(eng.store))
    seen: dict[str, bool] = {}
    release = threading.Event()

    def fake_execute(req, on_event=None):
        seen[req.chat_id] = req.use_worktree
        release.wait(5)
        raise RuntimeError("end")

    m.application.execute = fake_execute
    cfg = SessionConfig(mode="build")
    m.submit(proj, "c1", "edit a", config=cfg)
    assert m.submit(proj, "c2", "edit b", config=cfg)[0] == "queued"
    release.set()
    end = time.monotonic() + 5
    while len(seen) < 2 and time.monotonic() < end:
        time.sleep(0.02)
    assert seen == {"c1": False, "c2": False}
