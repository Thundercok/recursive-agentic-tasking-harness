"""/bg on a chat whose turn is still running queues behind it (in a worktree) instead of replacing the tracked run."""
from __future__ import annotations

import threading
import time
from pathlib import Path
from types import SimpleNamespace

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager, session_key


def _wait(pred, timeout: float = 5.0) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()


def test_bg_on_busy_chat_queues_and_keeps_its_worktree(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda **k: SimpleNamespace(agent="ollama")
    m = ExecutionManager(eng, SessionManager(eng.store))
    seen: list[tuple[str, bool]] = []
    cancels: dict[str, threading.Event] = {}
    release = threading.Event()

    def fake_execute(req, on_event=None):
        seen.append((req.prompt, req.use_worktree))
        cancels[req.prompt] = req.cancel_event
        if req.prompt == "first":
            while not (release.is_set() or req.cancel_event.is_set()):
                time.sleep(0.02)
        raise RuntimeError("end")

    m.application.execute = fake_execute
    assert m.submit(proj, "c1", "first")[0] == "started"
    assert _wait(lambda: len(seen) == 1)
    assert m.submit(proj, "c1", "bg job", use_worktree=True)[0] == "queued"
    time.sleep(0.2)
    assert [p for p, _ in seen] == ["first"]          # never two turns in one chat
    m.cancel_session(session_key(proj.resolve(), "c1"), join_timeout=2.0)
    assert cancels["first"].is_set()                  # the running turn is still the one /cancel reaches
    assert _wait(lambda: m.working_count() == 0)
    assert m.drain_next_queued(proj, "c1")            # a cancelled turn does not auto-drain; run the queue by hand
    assert _wait(lambda: len(seen) == 2)
    assert seen[1] == ("bg job", True)                # the queued /bg still runs in a worktree
    release.set()
    _wait(lambda: m.working_count() == 0)
