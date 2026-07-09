"""A cancelled or broken subchat still tells its parent, and never keeps the UI waiting."""
from __future__ import annotations

import queue
import time
from pathlib import Path
from types import SimpleNamespace

from rat import subchat
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager, TurnFinishedEvent
from rat.session import SessionManager, session_key


def _manager(tmp_path: Path) -> ExecutionManager:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda **k: SimpleNamespace(agent="ollama")
    return ExecutionManager(eng, SessionManager(eng.store))


def _wait(pred, timeout: float = 6.0) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()


def _proj(tmp_path: Path) -> Path:
    p = (tmp_path / "p").resolve()
    p.mkdir()
    return p


def _slow(req, on_event=None):
    time.sleep(0.8)
    raise RuntimeError("stopped")


def test_cancelled_subchat_reports_to_parent(tmp_path):
    m, proj = _manager(tmp_path), _proj(tmp_path)
    store = m.engine.store
    sub = subchat.create_subchat(store, proj, "c-main", "scan the logs")
    m.application.execute = _slow
    m.submit(proj, sub, "scan the logs")
    time.sleep(0.1)
    m.cancel_session(session_key(proj, sub), join_timeout=3)
    assert _wait(lambda: m.working_count() == 0)
    assert _wait(lambda: len(store.load_turns(proj, chat_id="c-main")) == 1)
    card = store.load_turns(proj, chat_id="c-main")[0].response
    assert "cancelled" in card
    assert subchat.load_links(store, proj)[sub]["status"] == "cancelled"


def test_failed_delivery_still_finishes_the_turn(tmp_path, monkeypatch):
    m, proj = _manager(tmp_path), _proj(tmp_path)
    store = m.engine.store
    sub = subchat.create_subchat(store, proj, "c-main", "scan the logs")

    def boom(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(store, "append_turn", boom)
    m.application.execute = lambda req, on_event=None: (_ for _ in ()).throw(RuntimeError("x"))
    m.submit(proj, sub, "scan the logs")
    assert _wait(lambda: m.working_count() == 0)
    seen = []
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and not seen:
        try:
            ev = m.event_queue.get(timeout=0.2)
        except queue.Empty:
            continue
        if isinstance(ev, TurnFinishedEvent):
            seen.append(ev)
    assert seen, "TurnFinishedEvent never posted"
