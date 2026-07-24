"""The shell runs each turn in a host process and tails its events (Phase 5)."""
from __future__ import annotations

import json
import queue
import subprocess
import sys
import time
from pathlib import Path

import pytest

from rat.config import load_config
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager, ProgressEvent, StepEvent, TurnFinishedEvent, TurnStartedEvent, _pid_alive
from rat.session import SessionConfig, SessionManager, session_key

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

ASK = SessionConfig(agent="claude", mode="ask")


@pytest.fixture
def mgr(tmp_path: Path, monkeypatch, fake_claude: str):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setenv("WAKEUP_NO_QUOTA_SYNC", "1")
    proj = (tmp_path / "proj").resolve()
    proj.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=proj, check=True)
    (proj / "a.txt").write_text("x\n")
    subprocess.run(["git", "add", "-A"], cwd=proj, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], cwd=proj, check=True)
    eng = WakeupEngine(load_config())
    m = ExecutionManager(eng, SessionManager(eng.store), hosts=True)
    yield m, proj
    m.cancel_all(join_timeout=3.0)


def _events(m: ExecutionManager, until, seconds: float = 30.0) -> list:
    out, t0 = [], time.monotonic()
    while time.monotonic() - t0 < seconds:
        try:
            out.append(m.event_queue.get(timeout=0.1))
        except queue.Empty:
            continue
        if until(out):
            return out
    raise AssertionError(f"timed out: {[type(e).__name__ for e in out]}")


def _finished(n: int):
    return lambda evs: sum(isinstance(e, TurnFinishedEvent) for e in evs) >= n


def test_a_turn_runs_in_a_host_and_its_events_arrive_in_order(mgr):
    m, proj = mgr
    assert m.submit(proj, "c1", "say hi", config=ASK)[0] == "started"
    run = m._runs[session_key(proj, "c1")]
    assert run.host_pid > 0  # its own process, not a thread here
    evs = _events(m, _finished(1))
    assert isinstance(evs[0], TurnStartedEvent) and isinstance(evs[-1], TurnFinishedEvent)
    assert not any(isinstance(e, (ProgressEvent, StepEvent)) for e in evs)  # the dock's, not the transcript's
    assert evs[-1].outcome.response_text == "ok" and evs[-1].error is None
    assert not m.is_running(session_key(proj, "c1"))
    assert list(m.turns_dir.glob("*.jsonl")) == []  # a delivered turn leaves no event file


def test_cancel_ends_the_host_within_two_seconds(mgr, monkeypatch):
    m, proj = mgr
    monkeypatch.setenv("FAKE_CLAUDE_WAIT_STEER", "1")  # the agent waits for a steer message that never comes
    m.submit(proj, "c1", "wait", config=ASK)
    _events(m, lambda evs: any(isinstance(e, TurnStartedEvent) for e in evs))
    pid = m._runs[session_key(proj, "c1")].host_pid
    t0 = time.monotonic()
    m.cancel_session(session_key(proj, "c1"), join_timeout=2.0)
    while _pid_alive(pid) and time.monotonic() - t0 < 2.0:
        time.sleep(0.05)
    assert not _pid_alive(pid), "host still running 2 s after cancel"
    fin = _events(m, _finished(1))[-1]
    assert fin.cancelled


def test_two_chats_run_at_once_and_each_takes_its_own_steer(mgr, monkeypatch):
    m, proj = mgr
    monkeypatch.setenv("FAKE_CLAUDE_WAIT_STEER", "1")
    m.submit(proj, "c1", "one", config=ASK)
    m.submit(proj, "c2", "two", config=ASK)
    _events(m, lambda evs: sum(isinstance(e, TurnStartedEvent) for e in evs) == 2)
    assert m.working_count() == 2
    assert m.steer(proj, "c1", "for one") == "steered_live"
    assert m.steer(proj, "c2", "for two") == "steered_live"
    fins = [e for e in _events(m, _finished(2)) if isinstance(e, TurnFinishedEvent)]
    assert sorted((f.chat_id, f.outcome.response_text) for f in fins) == [
        ("c1", "steered: for one"), ("c2", "steered: for two")]


def test_the_second_turn_host_does_not_resend_the_project_instructions(mgr, monkeypatch, tmp_path):
    m, proj = mgr
    log = tmp_path / "prompts"
    monkeypatch.setenv("FAKE_CLAUDE_LOG", str(log))
    (proj / "AGENTS.md").write_text("Always run pytest.")
    for i in (1, 2):
        assert m.submit(proj, "c1", f"say hi {i}", config=ASK)[0] == "started"
        _events(m, _finished(1))
    first, second = map(json.loads, log.read_text().splitlines())
    assert "Always run pytest." in first
    assert "say hi 2" in second and "Always run pytest." not in second
