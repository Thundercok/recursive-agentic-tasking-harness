"""`rat job run` from inside a chat turn reports back: the turn's spawns carry RAT_JOB_*, the build prompt tells the
agent how to hand off a long command, and a finished job comes back into its chat as a new turn."""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

from rat import jobs
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import RouteDecision
from rat.runtime import ExecutionManager, TurnStartedEvent
from rat.session import SessionManager


def test_finished_job_is_delivered_to_its_chat(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda prompt="", preferred=None, **kw: RouteDecision("claude", "t", ())  # type: ignore[method-assign]
    em = ExecutionManager(eng, SessionManager(eng.store))
    sent: list[tuple] = []
    em.application.execute = lambda req, on_event=None: sent.append((req.chat_id, req.prompt)) or (_ for _ in ()).throw(RuntimeError("stop"))  # type: ignore[method-assign]
    jdir = tmp_path / "state" / "jobs"
    jdir.mkdir(parents=True)
    log = jdir / "j1.log"
    log.write_text("all 3 tests passed\n")
    (jdir / "j1.json").write_text(json.dumps({
        "id": "j1", "command": "make test", "cwd": str(proj), "project": str(proj.resolve()), "chat_id": "c1",
        "owner": 0, "log": str(log), "started": time.time() - 60, "finished": time.time(), "status": "done",
        "pid": 1, "exit_code": 0}))
    assert em.deliver_finished_jobs() == 1
    ev = em.event_queue.get(timeout=5)
    while not isinstance(ev, TurnStartedEvent):
        ev = em.event_queue.get(timeout=5)
    assert ev.chat_id == "c1" and ev.prompt.startswith("[JOB j1 finished: exit 0")
    assert em.deliver_finished_jobs() == 0  # once only


def test_chat_turn_spawns_carry_job_env(tmp_path: Path, monkeypatch):
    seen: dict = {}
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))

    def fake(prompt, workdir, chat_id, state, **kw):
        seen.update(jobs.env_vars())
        seen["hint"] = jobs.prompt_hint()
        raise RuntimeError("stop")

    monkeypatch.setattr(eng, "_execute_chat_turn", fake)
    try:
        eng.execute_chat_turn("hi", tmp_path, "c9", eng.store.load_state())
    except RuntimeError:
        pass
    assert seen["RAT_JOB_CHAT"] == "c9" and seen["RAT_JOB_OWNER"] == str(os.getpid())
    assert "rat.jobs run" in seen["hint"]


def test_user_is_told_a_job_started_is_running_and_finished(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    em = ExecutionManager(eng, SessionManager(eng.store))
    jdir = tmp_path / "state" / "jobs"
    jdir.mkdir(parents=True)
    (jdir / "j2.json").write_text(json.dumps({
        "id": "j2", "command": "make test", "cwd": str(proj), "project": str(proj.resolve()), "chat_id": "c1",
        "owner": 0, "log": str(jdir / "j2.log"), "started": time.time(), "status": "running", "pid": os.getpid(),
        "exit_code": None}))
    assert [r["id"] for r in em.running_jobs(proj, "c1")] == ["j2"]
    assert em.running_jobs(proj, "other") == []
    assert em.announce_started_jobs() == 1
    assert em.announce_started_jobs() == 0  # once only
    ev = em.event_queue.get(timeout=5)
    assert ev.job_id == "j2" and ev.state == "started"
    assert "j2 running" in jobs.describe_running(em.running_jobs(proj, "c1")[0])
