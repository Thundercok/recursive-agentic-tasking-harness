"""Graceful exit & sleep parking: drain active turns, checkpoint chats, and restore on wake."""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.park import park_and_checkpoint, park_file, restore_parked_on_launch
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.ui import ShellEventView


def _make_ctx(tmp_path: Path) -> tuple[CommandContext, Path]:
    proj = tmp_path / "proj"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda **k: SimpleNamespace(agent="ollama")
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj, "c1")
    return ctx, proj


def _fake_outcome() -> SimpleNamespace:
    return SimpleNamespace(
        native_result=SimpleNamespace(
            worktree_path=None,
            worktree_branch=None,
            result=SimpleNamespace(diff="", exit_code=0),
        )
    )


def test_drain_all_waits_for_finishing_turn_and_blocks_queue(tmp_path: Path) -> None:
    ctx, proj = _make_ctx(tmp_path)
    started = threading.Event()
    calls: list[str] = []

    def fake_execute(req, on_event=None):
        calls.append(req.prompt)
        started.set()
        time.sleep(0.15)
        return _fake_outcome()

    ctx.runtime.application.execute = fake_execute
    assert ctx.runtime.submit(proj, "c1", "first")[0] == "started"
    assert started.wait(2.0)
    assert ctx.runtime.submit(proj, "c1", "second")[0] == "queued"

    drained, interrupted = ctx.runtime.drain_all(timeout_s=2.0)
    assert [d["chat_id"] for d in drained] == ["c1"]
    assert interrupted == []
    assert calls == ["first"]
    assert ctx.runtime.submit(proj, "c1", "third")[0] == "queued"
    assert ctx.runtime.submit_race(proj, "c1", ["ollama"], "race") is False
    assert ctx.runtime.deliver_finished_jobs() == 0
    assert ctx.runtime.deliver_inbox_messages() == 0


def test_drain_all_interrupts_slow_turn_on_timeout(tmp_path: Path) -> None:
    ctx, proj = _make_ctx(tmp_path)
    started = threading.Event()
    cancelled = threading.Event()

    def fake_execute(req, on_event=None):
        started.set()
        req.cancel_event.wait(5.0)
        if req.cancel_event.is_set():
            cancelled.set()
        return _fake_outcome()

    ctx.runtime.application.execute = fake_execute
    assert ctx.runtime.submit(proj, "c1", "slow")[0] == "started"
    assert started.wait(2.0)

    drained, interrupted = ctx.runtime.drain_all(timeout_s=0.1, join_timeout=1.5)
    assert drained == []
    assert [i["chat_id"] for i in interrupted] == ["c1"]
    assert cancelled.is_set()


def test_park_and_restore_roundtrip_and_secret_redaction(tmp_path: Path) -> None:
    ctx, proj = _make_ctx(tmp_path)
    ctx.sessions.enqueue(proj, "c1", "queued prompt")
    ctx.sessions.set_draft(proj, "c2", "finish login test")
    ctx.sessions.set_draft(proj, "c3", "sk-proj-1234567890abcdefghijklmnop")

    report = park_and_checkpoint(ctx, timeout_s=0.5, emit=lambda _m: None)
    fp = park_file(ctx.engine.cfg.state_dir)
    assert report.saved_path == fp
    assert fp.is_file()

    data = json.loads(fp.read_text(encoding="utf-8"))
    by_id = {c["chat_id"]: c for c in data["chats"]}
    assert by_id["c1"]["queued_count"] == 1
    assert by_id["c2"]["draft"] == "finish login test"
    assert "draft" not in by_id["c3"]
    assert by_id["c3"]["draft_redacted"] is True

    # Simulate fresh process on launch: c2 draft restored, existing c4 untouched.
    sm2 = SessionManager(ctx.engine.store, ctx.engine.store.load_state())
    sm2.set_draft(proj, "c2", "")
    lines: list[str] = []
    assert restore_parked_on_launch(ctx.engine.cfg.state_dir, sm2, emit=lines.append) is True
    assert sm2.get_draft(proj, "c2") == "finish login test"
    assert any("woke from park" in ln for ln in lines)
    assert not fp.exists()


def test_sleep_and_park_commands(tmp_path: Path, capsys) -> None:
    ctx, _proj = _make_ctx(tmp_path)
    res_bad = dispatch_command("/sleep nope", ctx)
    assert res_bad.handled is True and res_bad.exit_code is None
    assert "usage: /sleep" in capsys.readouterr().out
    assert ctx.parked is False

    res_neg = dispatch_command("/sleep -5", ctx)
    assert res_neg.handled is True and res_neg.exit_code is None
    assert ctx.parked is False

    res_ok = dispatch_command("/park 0", ctx)
    assert res_ok.exit_code == 0
    assert ctx.parked is True
    assert park_file(ctx.engine.cfg.state_dir).is_file()
