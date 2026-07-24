import stat
import subprocess
import time
from pathlib import Path

from rat.adapters.base import Budget, start_cancel_watcher
from rat.adapters.ollama import OllamaAdapter


def _fake_cli(tmp_path: Path) -> Path:
    exe = tmp_path / "fake-ollama"
    exe.write_text('#!/bin/sh\nif [ "$1" = "--version" ]; then echo "ollama version 0.0.1"; exit 0; fi\necho hi\nsleep 12\n')
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)
    return exe


def test_watcher_kills_after_max_seconds() -> None:
    proc = subprocess.Popen(["sleep", "12"], start_new_session=True)
    stop = start_cancel_watcher(proc, None, 0.5)
    t = time.monotonic()
    proc.wait(timeout=10)
    stop.set()
    assert time.monotonic() - t < 5


def test_streaming_run_stops_at_max_seconds(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "0")  # the `ollama run` CLI path
    adapter = OllamaAdapter(binary=str(_fake_cli(tmp_path)))
    t = time.monotonic()
    res = adapter.run("task", tmp_path, Budget(max_seconds=4.0), on_delta=lambda _d: None)
    assert time.monotonic() - t < 11  # the CLI sleeps 12; on a busy computer it needs a while to say "hi"
    assert res.exit_code != 0
    assert "hi" in res.stdout
