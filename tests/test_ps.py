"""/ps: RAT's own quota probe is named, rows stay one line, /ps stop <pid> ends a process RAT started."""
from __future__ import annotations

import re
import subprocess
import time
from types import SimpleNamespace

from rat import lifeline
from rat.commands import cmd_settings
from rat.procs import Proc
from rat.ui import dock

ANSI = re.compile(r"\x1b\[[0-9;]*m")
PROBE = "claude -p ok --output-format stream-json --verbose --model haiku --max-turns 1 --no-session-persistence"


def _ctx():
    return SimpleNamespace(
        runtime=SimpleNamespace(snapshots=lambda: []),
        sessions=SimpleNamespace(list_all_sessions=lambda cwd: []),
        cwd=".", chat_id=None,
    )


def _out(capsys) -> list[str]:
    return [ANSI.sub("", ln) for ln in capsys.readouterr().out.splitlines()]


def _table(monkeypatch):
    import os
    me = os.getpid()
    table = [
        Proc(901, me, "00:05", PROBE),
        Proc(902, 901, "00:05", "node /very/long/path/to/some-mcp-server " + "x" * 120),
        Proc(903, me, "00:01", "sleep 30"),
    ]
    monkeypatch.setattr("rat.procs.ps_table", lambda: table)
    return table


def test_quota_probe_tree_is_named_not_dash(monkeypatch, capsys):
    monkeypatch.setattr(lifeline, "owners", lambda: {})
    _table(monkeypatch)
    cmd_settings._cmd_ps("/ps", _ctx())
    lines = _out(capsys)
    assert sum("quota probe" in ln for ln in lines) == 2
    assert not any(ln.split()[:1] == ["902"] and " - " in ln for ln in lines)


def test_rows_are_one_line_at_80_columns(monkeypatch, capsys):
    monkeypatch.setenv("COLUMNS", "80")
    monkeypatch.setattr(lifeline, "owners", lambda: {})
    _table(monkeypatch)
    cmd_settings._cmd_ps("/ps", _ctx())
    assert all(len(ln) <= 80 for ln in _out(capsys))


def test_dock_count_leaves_the_probe_out(monkeypatch):
    _table(monkeypatch)
    monkeypatch.setattr(lifeline, "owners", lambda: {})
    monkeypatch.setitem(dock._PROC_CACHE, "busy", True)
    dock._refresh_proc_count()
    assert dock._PROC_CACHE["n"] == 1  # only `sleep 30`


def test_stop_ends_an_owned_process_group(capsys):
    key = "proj:chat"
    child = lifeline.run_owned(key, lambda: lifeline.popen(["sleep", "30"], start_new_session=True))()
    try:
        cmd_settings._cmd_ps(f"/ps stop {child.pid}", _ctx())
        assert f"stopped {child.pid} (" in "\n".join(_out(capsys))
        assert child.wait(timeout=10) is not None
    finally:
        if child.poll() is None:
            child.kill()
        lifeline.release(child)
        lifeline.forget_owners([child.pid])


def test_stop_refuses_a_pid_rat_does_not_own(capsys):
    other = subprocess.Popen(["sleep", "30"], start_new_session=True)
    try:
        cmd_settings._cmd_ps(f"/ps stop {other.pid}", _ctx())
        assert "not a RAT process" in "\n".join(_out(capsys))
        time.sleep(0.1)
        assert other.poll() is None
    finally:
        other.kill()
        other.wait()
