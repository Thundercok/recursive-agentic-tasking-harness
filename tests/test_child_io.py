"""How rat runs agent CLIs and the project check: every spawn is tied to RAT's life (lifeline), stderr is read
while stdout streams so a chatty CLI cannot stall a turn, and a cancelled turn reports exit 130 on every path."""
from __future__ import annotations

import json
import sys
import threading
from pathlib import Path

import pytest

from rat import lifeline
from rat.adapters import AgyAdapter, ClaudeCodeAdapter, OllamaAdapter
from rat.adapters.base import Budget
from rat.verifier import run_check
from rat.warm_pool import WarmAgySession

AGY_RESULT = json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": "done"}})
CLAUDE_RESULT = json.dumps({"type": "result", "subtype": "success", "result": "done"})


def _fake_cli(tmp_path: Path, name: str, body: str) -> str:
    """An executable Python script standing in for an agent CLI; `--version` prints a version and exits."""
    exe = tmp_path / name
    exe.write_text(
        f"#!{sys.executable}\nimport sys, time\n"
        "if '--version' in sys.argv:\n    print('fake 1.0'); sys.exit(0)\n" + body
    )
    exe.chmod(0o755)
    return str(exe)


@pytest.fixture
def spawned(monkeypatch: pytest.MonkeyPatch) -> list[list[str]]:
    """Records every command started through lifeline.popen."""
    seen: list[list[str]] = []
    real = lifeline.popen

    def spy(args, **kw):
        seen.append(list(args) if not isinstance(args, str) else [args])
        return real(args, **kw)

    monkeypatch.setattr(lifeline, "popen", spy)
    return seen


@pytest.mark.parametrize("streaming", [True, False])
def test_agy_runs_through_the_lifeline(streaming: bool, tmp_path: Path, spawned: list[list[str]]) -> None:
    exe = _fake_cli(tmp_path, "agy", f"print({AGY_RESULT!r})\n")
    hooks = {"on_delta": lambda _d: None} if streaming else {}
    res = AgyAdapter(binary=exe).run("hi", tmp_path, Budget(max_seconds=10), **hooks)
    assert res.exit_code == 0
    assert any(cmd[0] == exe and "-p" in cmd for cmd in spawned)


def test_project_check_runs_through_the_lifeline(tmp_path: Path, spawned: list[list[str]]) -> None:
    assert run_check("echo ok", tmp_path).passed
    assert spawned == [["echo ok"]]


@pytest.fixture(autouse=True)
def _ollama_cli_path(monkeypatch):
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "0")  # these fakes are CLIs; the default ollama path is the HTTP tool loop


_NOISY = "sys.stderr.write('x' * 300_000); sys.stderr.flush()\nprint({result!r}, flush=True)\n"


@pytest.mark.parametrize(
    "make",
    [
        lambda exe: (AgyAdapter(binary=exe), {"on_delta": lambda _d: None}, AGY_RESULT),
        lambda exe: (ClaudeCodeAdapter(binary=exe), {"on_delta": lambda _d: None}, CLAUDE_RESULT),
        lambda exe: (OllamaAdapter(binary=exe), {"on_delta": lambda _d: None}, "done"),
    ],
    ids=["agy", "claude", "ollama"],
)
def test_streaming_turn_survives_a_cli_that_floods_stderr(make, tmp_path: Path) -> None:
    exe = tmp_path / "cli"
    adp, hooks, result_line = make(str(exe))
    _fake_cli(tmp_path, "cli", _NOISY.format(result=result_line))
    out: dict = {}
    t = threading.Thread(target=lambda: out.update(res=adp.run("hi", tmp_path, Budget(max_seconds=10), **hooks)), daemon=True)
    t.start()
    t.join(timeout=8)
    assert not t.is_alive(), "turn stalled: stderr was not read while stdout streamed"
    assert out["res"].exit_code == 0
    assert len(out["res"].stderr) == 300_000


def test_cancelled_warm_turn_reports_exit_130(tmp_path: Path) -> None:
    init = json.dumps({"event": "init", "conversation_id": "c1"})
    exe = _fake_cli(tmp_path, "agy", f"sys.stdin.readline()\nprint({init!r}, flush=True)\ntime.sleep(30)\n")
    sess = WarmAgySession(exe, "agy-claude", tmp_path, None, None, "auto", True)
    cancel = threading.Event()
    threading.Timer(0.5, cancel.set).start()
    try:
        res, _ = sess.run_turn("hi", tmp_path, Budget(max_seconds=10), cancel_event=cancel)
    finally:
        sess.close()
    assert res.exit_code == 130


def test_warm_turn_survives_a_cli_that_floods_stderr(tmp_path: Path) -> None:
    exe = _fake_cli(tmp_path, "agy", "sys.stdin.readline()\n" + _NOISY.format(result=AGY_RESULT) + "time.sleep(30)\n")
    sess = WarmAgySession(exe, "agy-claude", tmp_path, None, None, "auto", True)
    out: dict = {}
    t = threading.Thread(target=lambda: out.update(r=sess.run_turn("hi", tmp_path, Budget(max_seconds=10))), daemon=True)
    t.start()
    t.join(timeout=8)
    sess.close()
    assert not t.is_alive(), "warm turn stalled: the session's stderr was never read"
    assert out["r"][0].exit_code == 0
