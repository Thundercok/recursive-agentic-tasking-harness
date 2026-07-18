"""A message queued while a /bg turn runs starts once that turn ends, as it does after a normal turn."""
from __future__ import annotations

import threading
import time
from pathlib import Path
from types import SimpleNamespace

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager


def _wait(pred, timeout: float = 5.0) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()


def _ok():
    return SimpleNamespace(native_result=SimpleNamespace(
        worktree_path=None, worktree_branch=None, response_text="ok",
        result=SimpleNamespace(exit_code=0, diff=""),
    ))


def test_message_queued_behind_bg_turn_runs_after_it(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda **k: SimpleNamespace(agent="ollama")
    m = ExecutionManager(eng, SessionManager(eng.store))
    seen: list[str] = []
    release = threading.Event()

    def fake_execute(req, on_event=None):
        seen.append(req.prompt)
        if req.prompt == "bg job":
            release.wait(5)
        return _ok()

    m.application.execute = fake_execute
    assert m.submit(proj, "c1", "bg job", use_worktree=True)[0] == "started"
    assert _wait(lambda: seen == ["bg job"])
    assert m.submit(proj, "c1", "next")[0] == "queued"
    release.set()
    assert _wait(lambda: seen == ["bg job", "next"])
    _wait(lambda: m.working_count() == 0)
