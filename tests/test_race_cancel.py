"""/cancel reaches every /race lane, and /race on a busy chat does not hide the running turn."""
from __future__ import annotations

import threading
import time
from pathlib import Path
from types import SimpleNamespace

from rat import engine as engine_mod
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


def test_cancel_reaches_each_race_lane(tmp_path: Path, monkeypatch):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    lane_events: dict[str, object] = {}

    def fake_once(agent, *a, **k):
        ev = k.get("cancel_event")
        lane_events[agent] = ev
        while ev is not None and not ev.is_set():
            time.sleep(0.02)
        return SimpleNamespace(result=SimpleNamespace(exit_code=1), verdict=SimpleNamespace(status="rejected"),
                               worktree_path=None, worktree_branch=None)

    monkeypatch.setattr(eng, "execute_once", fake_once)
    monkeypatch.setattr(engine_mod, "score_candidate", lambda o: 1)
    m = ExecutionManager(eng, SessionManager(eng.store))
    proj = tmp_path / "p"
    proj.mkdir()
    assert m.submit_race(proj, "c1", ["a", "b"], "do it")
    assert _wait(lambda: len(lane_events) == 2)
    assert all(ev is not None for ev in lane_events.values())   # without the event the lanes could never stop
    m.cancel_session(session_key(proj.resolve(), "c1"), join_timeout=3.0)
    assert _wait(lambda: m.working_count() == 0)


def test_race_on_busy_chat_is_refused(tmp_path: Path):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda **k: SimpleNamespace(agent="ollama")
    m = ExecutionManager(eng, SessionManager(eng.store))
    proj = tmp_path / "p"
    proj.mkdir()
    cancels: list[threading.Event] = []

    def fake_execute(req, on_event=None):
        cancels.append(req.cancel_event)
        while not req.cancel_event.is_set():
            time.sleep(0.02)
        raise RuntimeError("end")

    m.application.execute = fake_execute
    m.submit(proj, "c1", "first")
    assert _wait(lambda: len(cancels) == 1)
    assert m.submit_race(proj, "c1", ["a", "b"], "race") is False
    m.cancel_session(session_key(proj.resolve(), "c1"), join_timeout=2.0)
    assert cancels[0].is_set()
    assert _wait(lambda: m.working_count() == 0)
