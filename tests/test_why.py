"""/why says why for every verdict, with the evidence and one fix, in one screen."""
from __future__ import annotations

import re

from rich.console import Console

from rat.commands import CommandContext, dispatch_command
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runlog import RunLogEntry, append_entry
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.shell import ShellEventView
from rat.store import SessionTurn

_ANSI = re.compile(r"\x1b\[[0-9;]*m")


def _ctx(tmp_path, monkeypatch) -> CommandContext:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "default")


def _turn(ctx, tmp_path, verdict, raw="", log_text="", **kw) -> None:
    raw_path = tmp_path / "raw.json"
    if raw:
        raw_path.write_text(log_text)
    ctx.engine.store.append_turn(
        tmp_path, SessionTurn.make("claude_code", "p", "r", verdict, raw_path=str(raw_path) if raw else "", **kw),
        chat_id="default")


def _row(ctx, tmp_path, reason, seconds, max_seconds=300) -> None:
    append_entry(ctx.engine.cfg.runlog_file, RunLogEntry(
        task_id="t", agent="claude_code", version="1", budget={"max_seconds": max_seconds}, tokens=None,
        seconds=seconds, verdict="rejected", raw_log_paths=[str(tmp_path / "raw.json")], reject_reason=reason))


def _why(ctx, capsys) -> str:
    dispatch_command("/why", ctx)
    out = _ANSI.sub("", capsys.readouterr().out)
    lines = out.splitlines()
    assert len(lines) <= 24 and all(len(x) <= 80 for x in lines), out
    return out


def test_killed_at_time_cap(tmp_path, monkeypatch, capsys) -> None:
    ctx = _ctx(tmp_path, monkeypatch)
    _turn(ctx, tmp_path, "rejected", raw=True, log_text="x")
    _row(ctx, tmp_path, "agent was killed (SIGKILL)", 301)
    out = _why(ctx, capsys)
    assert "stopped at the time cap (300 s)" in out and "→ /retry" in out


def test_killed_before_cap(tmp_path, monkeypatch, capsys) -> None:
    ctx = _ctx(tmp_path, monkeypatch)
    _turn(ctx, tmp_path, "rejected", raw=True, log_text="x")
    _row(ctx, tmp_path, "agent was killed (SIGKILL)", 42)
    assert "killed (SIGKILL) after 42 s" in _why(ctx, capsys)


def test_exit_code_shows_log_tail(tmp_path, monkeypatch, capsys) -> None:
    ctx = _ctx(tmp_path, monkeypatch)
    import json

    log = {"exit_code": 1, "stdout": "\n".join(f"line{i}" for i in range(20)), "stderr": ""}
    _turn(ctx, tmp_path, "rejected", raw=True, log_text=json.dumps(log))
    _row(ctx, tmp_path, "agent exited with code 1", 5)
    out = _why(ctx, capsys)
    assert "exit code 1" in out and "line19" in out and "line12" in out and "line11" not in out
    assert "→ /replay" in out


def test_check_failed(tmp_path, monkeypatch, capsys) -> None:
    ctx = _ctx(tmp_path, monkeypatch)
    _turn(ctx, tmp_path, "rejected", check_passed=False)
    out = _why(ctx, capsys)
    assert "check failed" in out and "→ /check last" in out


def test_no_runlog_row(tmp_path, monkeypatch, capsys) -> None:
    ctx = _ctx(tmp_path, monkeypatch)
    _turn(ctx, tmp_path, "rejected", raw=True, log_text="x")
    out = _why(ctx, capsys)
    assert "no run log row" in out and "→ /replay" in out


def test_low_with_claims_as_today(tmp_path, monkeypatch, capsys) -> None:
    ctx = _ctx(tmp_path, monkeypatch)
    _turn(ctx, tmp_path, "low", unsupported_claims=["file_not_in_diff(a.py): I edited a.py"])
    assert "file_not_in_diff" in _why(ctx, capsys)


def test_verified_shows_evidence(tmp_path, monkeypatch, capsys) -> None:
    ctx = _ctx(tmp_path, monkeypatch)
    _turn(ctx, tmp_path, "verified", check_passed=True)
    assert "verified: project check passed" in _why(ctx, capsys)


def test_exit_code_prefers_stderr(tmp_path, monkeypatch, capsys) -> None:
    import json

    ctx = _ctx(tmp_path, monkeypatch)
    log = {"exit_code": 1, "stdout": "noise", "stderr": "Traceback\nValueError: bad"}
    _turn(ctx, tmp_path, "rejected", raw=True, log_text=json.dumps(log))
    _row(ctx, tmp_path, "agent exited with code 1", 5)
    out = _why(ctx, capsys)
    assert "ValueError: bad" in out and "noise" not in out
