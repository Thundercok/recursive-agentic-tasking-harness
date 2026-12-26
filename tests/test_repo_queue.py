"""Two chats that build in one repo take turns: the second waits in the queue and starts by itself. Nothing is moved
into a worktree unless /bg asked for it."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.lifeline import start_token
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager, session_key
from rat.turn_spec import TurnSpec, spec_path_for

BUILD, ASK = SessionConfig(mode="build"), SessionConfig(mode="ask")


def _wait(pred, timeout: float = 5.0) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.01)
    return pred()


class Rig:
    """An ExecutionManager whose turns run until the test lets them go."""

    def __init__(self, tmp_path: Path) -> None:
        self.proj = tmp_path / "p"
        (self.proj / ".git").mkdir(parents=True)
        eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
        eng.choose_agent = lambda **k: SimpleNamespace(agent="ollama")
        self.m = ExecutionManager(eng, SessionManager(eng.store))
        self.m.start_job_delivery = lambda: None  # the tests call the poll's work themselves
        self.seen: list[str] = []
        self.requests: dict = {}
        self.gates: dict[str, threading.Event] = {}
        self.fail: set[str] = set()
        self.m.application.execute = self._execute

    def _execute(self, req, on_event=None):
        self.seen.append(req.prompt)
        self.requests[req.prompt] = req
        gate = self.gates.setdefault(req.prompt, threading.Event())
        while not (gate.is_set() or req.cancel_event.is_set()):
            time.sleep(0.01)
        if req.prompt in self.fail:
            raise RuntimeError("broke")
        return SimpleNamespace(native_result=SimpleNamespace(
            worktree_path=None, worktree_branch=None, response_text="ok", result=SimpleNamespace(exit_code=0, diff="")))

    def send(self, chat: str, prompt: str, cfg: SessionConfig = BUILD, proj: Path | None = None, **kw) -> str:
        status = self.m.submit(proj or self.proj, chat, prompt, config=cfg, **kw)[0]
        if status == "started":
            assert _wait(lambda: prompt in self.seen)
        return status

    def finish(self, prompt: str) -> None:
        self.gates.setdefault(prompt, threading.Event()).set()

    def close(self) -> None:
        self.m.cancel_all(join_timeout=2.0)


@pytest.fixture
def rig(tmp_path: Path):
    r = Rig(tmp_path)
    yield r
    r.close()


def test_second_build_waits_and_then_runs_in_the_repo_itself(rig: Rig):
    assert rig.send("A", "a1") == "started"
    assert rig.send("B", "b1") == "queued"
    time.sleep(0.1)
    assert rig.seen == ["a1"]
    rig.finish("a1")
    assert _wait(lambda: rig.seen == ["a1", "b1"])
    assert rig.requests["b1"].use_worktree is False


def test_reading_turns_do_not_wait(rig: Rig):
    rig.send("A", "a1")
    assert rig.send("B", "why?", ASK) == "started"
    assert rig.send("C", "plan it", SessionConfig(mode="plan")) == "started"


def test_a_build_does_not_wait_for_a_reading_turn(rig: Rig):
    rig.send("A", "why?", ASK)
    assert rig.send("B", "b1") == "started"


def test_auto_mode_counts_as_the_mode_it_picks(rig: Rig):
    auto = SessionConfig(mode="auto")
    rig.send("A", "fix the crash in parser.py", auto)
    assert rig.send("B", "add a --verbose flag to cli.py", auto) == "queued"


def test_bg_runs_beside_it_in_a_worktree_and_holds_nobody_up(rig: Rig):
    rig.send("A", "bg job", use_worktree=True)
    assert rig.send("B", "b1") == "started"
    assert rig.send("C", "other bg", use_worktree=True) == "started"
    assert rig.requests["other bg"].use_worktree is True


def test_other_repos_do_not_wait(rig: Rig, tmp_path: Path):
    other = tmp_path / "other"
    (other / ".git").mkdir(parents=True)
    rig.send("A", "a1")
    assert rig.send("B", "b1", proj=other) == "started"


def test_a_subfolder_is_the_same_repo(rig: Rig):
    sub = rig.proj / "web"
    sub.mkdir()
    rig.send("A", "a1")
    assert rig.send("B", "b1", proj=sub) == "queued"
    rig.finish("a1")
    assert _wait(lambda: "b1" in rig.seen)


@pytest.mark.parametrize("how", ["cancelled", "failed"])
def test_a_waiting_build_starts_however_the_first_one_ends(rig: Rig, how: str):
    rig.send("A", "a1")
    rig.send("B", "b1")
    if how == "failed":
        rig.fail.add("a1")
        rig.finish("a1")
    else:
        rig.m.cancel_session(session_key(rig.proj.resolve(), "A"))
    assert _wait(lambda: "b1" in rig.seen)


def test_waiting_builds_run_one_at_a_time_first_come_first_served(rig: Rig):
    rig.send("A", "a1")
    rig.send("B", "b1")
    rig.send("A", "a2")  # behind A's own turn, and asked for after b1
    rig.send("C", "c1")
    for done, nxt in (("a1", "b1"), ("b1", "a2"), ("a2", "c1")):
        rig.finish(done)
        assert _wait(lambda nxt=nxt: rig.seen[-1] == nxt), rig.seen
        time.sleep(0.05)
        assert rig.seen[-1] == nxt
    assert rig.seen == ["a1", "b1", "a2", "c1"]


def test_a_message_behind_a_cancelled_turn_of_its_own_chat_still_waits_for_the_person(rig: Rig):
    rig.send("A", "a1")
    rig.send("A", "a2")
    rig.m.cancel_session(session_key(rig.proj.resolve(), "A"))
    time.sleep(0.15)
    assert rig.seen == ["a1"]


def test_steering_keeps_the_repo(rig: Rig):
    rig.send("A", "a1")
    rig.send("B", "b1")
    rig.m.steer(rig.proj, "A", "a1 but smaller", config=BUILD)
    assert _wait(lambda: "a1 but smaller" in rig.seen)
    assert "b1" not in rig.seen
    rig.finish("a1 but smaller")
    assert _wait(lambda: "b1" in rig.seen)


def test_a_removed_message_never_starts(rig: Rig):
    rig.send("A", "a1")
    rig.send("B", "b1")
    rig.m.sessions.clear_queue(rig.proj, "B")
    rig.finish("a1")
    assert _wait(lambda: rig.m.working_count() == 0)
    time.sleep(0.05)
    assert rig.seen == ["a1"]


def test_queue_run_does_not_jump_the_line(rig: Rig):
    rig.send("A", "a1")
    rig.send("B", "b1")
    assert rig.m.drain_next_queued(rig.proj, "B") is False
    assert rig.seen == ["a1"]


def test_split_survives_the_queue(rig: Rig):
    rig.send("A", "a1")
    assert rig.send("B", "b1", split=("claude", "agy-cheap")) == "queued"
    assert tuple(rig.m.sessions.list_queue(rig.proj, "B")[0].split) == ("claude", "agy-cheap")


def test_it_says_who_it_waits_for(rig: Rig):
    rig.send("A", "a1")
    rig.send("B", "b1")
    assert rig.m.waiting_for(rig.proj, "B") == "a1"
    assert rig.m.waiting_for(rig.proj, "A") == ""


def test_quitting_does_not_start_the_waiting_build(rig: Rig):
    rig.send("A", "a1")
    rig.send("B", "b1")
    rig.m.cancel_all(join_timeout=2.0)
    time.sleep(0.1)
    assert rig.seen == ["a1"]
    assert len(rig.m.sessions.list_queue(rig.proj, "B")) == 1


def test_a_build_in_another_open_window_counts(rig: Rig):
    host = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        base = rig.m.turns_dir / "p-Z-1"
        spec = TurnSpec(project_dir=str(rig.proj.resolve()), chat_id="Z", prompt="z", config={"mode": "build"},
                        events_path=f"{base}.jsonl", pid_path=f"{base}.pid", owner_pid=os.getppid())
        base.parent.mkdir(parents=True, exist_ok=True)
        spec.save(spec_path_for(spec))
        Path(spec.pid_path).write_text(json.dumps({"pid": host.pid, "token": start_token(host.pid)}), encoding="utf-8")
        assert rig.send("B", "b1") == "queued"
        assert rig.m.start_waiting_builds() == 0
    finally:
        host.kill()
        host.wait()
    assert rig.m.start_waiting_builds() == 1
    assert _wait(lambda: rig.seen == ["b1"])


@pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")
def test_in_real_turn_processes(tmp_path: Path, monkeypatch, fake_claude: str):
    from rat.config import load_config
    from rat.runtime import TurnFinishedEvent, TurnStartedEvent

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setenv("WAKEUP_NO_QUOTA_SYNC", "1")
    proj = (tmp_path / "proj").resolve()
    proj.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=proj, check=True)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "i", "--allow-empty"], cwd=proj, check=True)
    eng = WakeupEngine(load_config())
    m = ExecutionManager(eng, SessionManager(eng.store), hosts=True)
    cfg = SessionConfig(agent="claude", mode="build")
    try:
        assert m.submit(proj, "A", "say hi", config=cfg)[0] == "started"
        assert m.submit(proj, "B", "say hi too", config=cfg)[0] == "queued"
        order: list[tuple[str, str]] = []
        end = time.monotonic() + 40
        while len(order) < 4 and time.monotonic() < end:
            try:
                ev = m.event_queue.get(timeout=0.2)
            except Exception:
                continue
            if isinstance(ev, (TurnStartedEvent, TurnFinishedEvent)):
                order.append((ev.chat_id, "start" if isinstance(ev, TurnStartedEvent) else "end"))
        assert order == [("A", "start"), ("A", "end"), ("B", "start"), ("B", "end")]
        assert not list((tmp_path / "state").rglob("worktrees/*"))
    finally:
        m.cancel_all(join_timeout=2.0)
