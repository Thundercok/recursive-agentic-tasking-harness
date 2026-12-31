"""A turn host runs one chat turn in its own process and tells it as an event file (Phase 5)."""
from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.runtime import RouteEvent, TurnFinishedEvent, TurnStartedEvent
from rat.store import WorkspaceStore
from rat.turn_events import EventReader
from rat.turn_spec import TurnSpec, send_steer, start_host

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")


@pytest.fixture
def host_env(tmp_path: Path, monkeypatch, fake_claude: str):
    state = tmp_path / "state"
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    monkeypatch.setenv("WAKEUP_NO_QUOTA_SYNC", "1")
    proj = tmp_path / "proj"
    proj.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=proj, check=True)
    (proj / "a.txt").write_text("x\n")
    subprocess.run(["git", "add", "-A"], cwd=proj, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"], cwd=proj, check=True)
    ev = tmp_path / "turns"
    spec = TurnSpec(project_dir=str(proj.resolve()), chat_id="c1", prompt="say hi",
                    config={"agent": "claude", "mode": "ask"}, events_path=str(ev / "c1.jsonl"),
                    steer_path=str(ev / "c1.steer"), pid_path=str(ev / "c1.pid"))
    return spec, WorkspaceStore(WakeupConfig(state_dir=state))


def _until_finished(path: Path, seconds: float = 60.0, on_event=None) -> list:
    reader, evs, t0 = EventReader(path), [], time.monotonic()
    while time.monotonic() - t0 < seconds:
        for ev in reader.read_new():
            evs.append(ev)
            if on_event is not None:
                on_event(ev)
        if evs and isinstance(evs[-1], TurnFinishedEvent):
            return evs
        time.sleep(0.1)
    raise AssertionError(f"no TurnFinished after {seconds}s: {[type(e).__name__ for e in evs]}; "
                         f"stderr: {Path(path).with_suffix('.err').read_text()[-2000:]}")


def test_host_writes_the_turn_from_start_to_finish(host_env):
    spec, store = host_env
    pid = start_host(spec)
    assert pid > 0
    evs = _until_finished(Path(spec.events_path))
    assert isinstance(evs[0], TurnStartedEvent) and evs[0].agent == "claude"
    assert any(isinstance(e, RouteEvent) for e in evs)
    fin = evs[-1]
    assert (fin.error, fin.cancelled) == (None, False)
    assert fin.outcome.response_text == "ok"
    turns = store.load_turns(Path(spec.project_dir), chat_id="c1")
    assert [t.prompt for t in turns] == ["say hi"]  # appended once
    # The host removes its pid file just after TurnFinished, never before (rat/turn_host.py says why): wait for it.
    t0 = time.monotonic()
    while Path(spec.pid_path).exists() and time.monotonic() - t0 < 10:
        time.sleep(0.02)
    assert not Path(spec.pid_path).exists()  # gone once the turn has ended


def test_a_steer_line_reaches_the_agent(host_env, monkeypatch):
    spec, _store = host_env
    monkeypatch.setenv("FAKE_CLAUDE_WAIT_STEER", "1")
    start_host(spec)
    sent = []

    def _steer_once(ev) -> None:
        if isinstance(ev, TurnStartedEvent) and not sent:
            assert ev.live_steer
            send_steer(Path(spec.steer_path), "use the short name")
            sent.append(1)

    evs = _until_finished(Path(spec.events_path), on_event=_steer_once)
    assert evs[-1].outcome.response_text == "steered: use the short name"
