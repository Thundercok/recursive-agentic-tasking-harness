"""First run with no usable agent CLI: the shell turn reports the routing error instead of crashing, the message
names CLIs found but not routed, and the codex placeholder is never shown ready or pinned."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat import probe
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.learned_router import LearnedRouter
from rat.outcomes import RuntimeStatus
from rat.routing import choose_agent
from rat.runtime import ExecutionManager, TurnFinishedEvent
from rat.session import SessionManager


def _no_route(*_a, **_k):
    raise RuntimeError("No agent CLI found on PATH.")


def test_shell_turn_with_no_agent_reports_error(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = _no_route  # type: ignore[method-assign]
    em = ExecutionManager(eng, SessionManager(eng.store))
    em.submit(proj, "c1", "hello")
    ev = em.event_queue.get(timeout=5)
    while not isinstance(ev, TurnFinishedEvent):
        ev = em.event_queue.get(timeout=5)
    assert ev.error and "No agent CLI" in ev.error
    assert not em._runs
    # the chat is free again: a second prompt is not queued behind a dead slot
    status, _q, _a = em.submit(proj, "c1", "again")
    assert status == "started"


def test_no_route_names_found_but_unrouted_lane(tmp_path: Path):
    cfg = WakeupConfig(state_dir=tmp_path / "s")
    probed = tuple(RuntimeStatus(n, False, None, False, "not installed") for n in cfg.default_order)
    probed += (RuntimeStatus("gemini", True, "/x/gemini", False, "needs GEMINI_API_KEY"),)
    with pytest.raises(RuntimeError) as ei:
        choose_agent(cfg, LearnedRouter(tmp_path / "r.json"), probed, "fix the bug")
    msg = str(ei.value)
    assert "gemini" in msg and "No agent CLI found" not in msg


def test_codex_placeholder_is_not_ready(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(probe.shutil, "which", lambda b: f"/usr/bin/{b}" if b == "codex" else None)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "s"))
    st = {r.name: r for r in eng.probe_runtimes()}["codex"]
    assert not st.available
    assert "not supported" in st.note
    with pytest.raises(RuntimeError) as ei:
        eng.choose_agent("hi", preferred="codex")
    assert "not supported" in str(ei.value)
