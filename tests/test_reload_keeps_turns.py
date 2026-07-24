"""Turns outlive the shell: a restarted RAT adopts running turns and reports finished ones once (Phase 5)."""
from __future__ import annotations

import json
import os
import queue
import signal
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import pytest

from rat.config import load_config
from rat.engine import WakeupEngine
from rat.runtime import HOST_GONE, ExecutionManager, TurnFinishedEvent, TurnStartedEvent
from rat.session import SessionConfig, SessionManager, session_key
from rat.turn_spec import TurnSpec

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

REPO = Path(__file__).resolve().parent.parent
ASK = SessionConfig(agent="claude", mode="ask")


@pytest.fixture
def proj(tmp_path: Path, monkeypatch, fake_claude: str) -> Path:
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setenv("WAKEUP_NO_QUOTA_SYNC", "1")
    p = (tmp_path / "proj").resolve()
    p.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=p, check=True)
    (p / "a.txt").write_text("x\n")
    subprocess.run(["git", "add", "-A"], cwd=p, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], cwd=p, check=True)
    return p


def _manager() -> ExecutionManager:
    eng = WakeupEngine(load_config())
    return ExecutionManager(eng, SessionManager(eng.store), hosts=True)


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


def _finished(evs) -> list[TurnFinishedEvent]:
    return [e for e in evs if isinstance(e, TurnFinishedEvent)]


def _quiet(m: ExecutionManager, seconds: float = 1.0) -> list:
    """Whatever else reaches the UI in the next `seconds`."""
    end, out = time.monotonic() + seconds, []
    while time.monotonic() < end:
        try:
            out.append(m.event_queue.get(timeout=0.05))
        except queue.Empty:
            pass
    return out


def _shell_that_dies(proj: Path, chat: str, *, after: str) -> None:
    """Another RAT process starts a turn on `chat`, then ends without settling it (a crash; execv replaces it alike).
    `after` is "started" (the turn is still running) or "finished" (the host is done, the result undelivered)."""
    script = textwrap.dedent(f"""
        import os, queue, time
        from pathlib import Path
        from rat.config import load_config
        from rat.engine import WakeupEngine
        from rat.runtime import ExecutionManager, TurnStartedEvent
        from rat.session import SessionConfig, SessionManager, session_key
        eng = WakeupEngine(load_config())
        m = ExecutionManager(eng, SessionManager(eng.store), hosts=True)
        m._settle = lambda *a, **k: None  # dies before it reports anything
        m.submit(Path({str(proj)!r}), {chat!r}, "say hi", config=SessionConfig(agent="claude", mode="ask"))
        run = m._runs[session_key(Path({str(proj)!r}), {chat!r})]
        while not run.live_steer and {after!r} == "started":
            time.sleep(0.05)
        while {after!r} == "finished" and run.steer_path.with_suffix(".pid").exists():  # the host removes it last
            time.sleep(0.05)
        os._exit(0)
    """)
    env = dict(os.environ, PYTHONPATH=str(REPO))
    subprocess.run([sys.executable, "-c", script], env=env, check=True, timeout=60)


def test_a_new_shell_adopts_a_running_turn_and_reports_it_once(proj, monkeypatch):
    monkeypatch.setenv("FAKE_CLAUDE_WAIT_STEER", "1")  # the turn waits for us
    _shell_that_dies(proj, "c1", after="started")
    time.sleep(2.0)  # RAT is down for a while
    m = _manager()
    assert m.adopt() == 1
    skey = session_key(proj, "c1")
    assert m.is_running(skey) and m.working_count() == 1
    started = json.loads(next(m.turns_dir.glob("*.pid")).read_text())["started"]
    shown = time.monotonic() - m._runs[skey].started_at
    assert abs(shown - (time.time() - started)) < 0.5  # the timer goes on from the turn's start, not from 0
    t0 = time.monotonic()
    while not m.has_live_steer(skey) and time.monotonic() - t0 < 30:  # on a busy computer the turn is still starting
        time.sleep(0.05)
    assert m.has_live_steer(skey)
    assert m.steer(proj, "c1", "carry on") == "steered_live"
    fins = _finished(_events(m, lambda evs: bool(_finished(evs))))
    assert [f.outcome.response_text for f in fins] == ["steered: carry on"]
    assert not _finished(_quiet(m))
    assert not m.is_running(skey)
    assert list(m.turns_dir.iterdir()) == []
    assert _manager().adopt() == 0  # delivered once: nothing left for the next start


def test_a_turn_that_finished_while_no_shell_ran_is_reported_once(proj):
    _shell_that_dies(proj, "c1", after="finished")
    m = _manager()
    assert m.adopt() == 1
    fins = _finished(_events(m, lambda evs: bool(_finished(evs))))
    assert len(fins) == 1 and fins[0].outcome.response_text == "ok" and fins[0].error is None
    assert not _finished(_quiet(m, 0.5))
    assert _manager().adopt() == 0


def test_another_open_window_keeps_its_own_turns(proj, monkeypatch):
    monkeypatch.setenv("FAKE_CLAUDE_WAIT_STEER", "1")
    m1 = _manager()
    m1.submit(proj, "c1", "wait", config=ASK)
    _events(m1, lambda evs: any(isinstance(e, TurnStartedEvent) for e in evs))
    spec_file = next(m1.turns_dir.glob("*.spec.json"))
    spec = TurnSpec.load(spec_file)
    spec.owner_pid = os.getppid()  # a live process that is not this one: another RAT window
    spec.save(spec_file)
    assert _manager().adopt() == 0
    m1.cancel_all(join_timeout=3.0)


def test_a_killed_host_is_reported_once_and_the_chat_stays_usable(proj, monkeypatch):
    monkeypatch.setenv("FAKE_CLAUDE_WAIT_STEER", "1")
    m = _manager()
    m.submit(proj, "c1", "wait", config=ASK)
    _events(m, lambda evs: any(isinstance(e, TurnStartedEvent) for e in evs))
    os.killpg(m._runs[session_key(proj, "c1")].host_pid, signal.SIGKILL)
    fins = _finished(_events(m, lambda evs: bool(_finished(evs)), seconds=10))
    assert [f.error for f in fins] == [HOST_GONE]
    assert not _finished(_quiet(m))
    monkeypatch.delenv("FAKE_CLAUDE_WAIT_STEER")
    assert m.submit(proj, "c1", "again", config=ASK)[0] == "started"
    fins = _finished(_events(m, lambda evs: bool(_finished(evs))))
    assert fins[0].outcome.response_text == "ok"


def test_pid_file_exists_as_soon_as_the_turn_starts(proj, monkeypatch):
    monkeypatch.setenv("FAKE_CLAUDE_WAIT_STEER", "1")
    m = _manager()
    m.submit(proj, "c1", "wait", config=ASK)
    pid_file = next(m.turns_dir.glob("*.pid"))  # no gap a restart could fall into
    assert json.loads(pid_file.read_text())["pid"] == m._runs[session_key(proj, "c1")].host_pid
    m.cancel_all(join_timeout=3.0)
