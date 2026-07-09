"""/state +task never reuses a task number, so a new task can't replace an open one."""
from __future__ import annotations

from pathlib import Path

from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView


def test_new_task_after_a_done_one_keeps_the_open_ones(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    proj = tmp_path / "proj"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj, "c1")
    for line in ("/state +task write parser", "/state +task write tests", "/state done t1", "/state +task update docs"):
        dispatch_command(line, ctx)
    st = eng.store.get_session_state(proj, chat_id="c1")
    assert st.open_tasks == {"t2": "write tests", "t3": "update docs"}
    assert st.completed_tasks == {"t1": "write parser"}
