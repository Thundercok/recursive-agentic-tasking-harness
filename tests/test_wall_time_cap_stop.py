"""Every lane killed at its wall limit reports a cap stop (paused), not a plain failure."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from rat.adapters.agy import AgyAdapter
from rat.adapters.base import Budget
from rat.adapters.gemini import GeminiAdapter
from rat.adapters.ollama import OllamaAdapter

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake CLI is a POSIX script")

@pytest.fixture(autouse=True)
def _ollama_cli_path(monkeypatch):
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "0")  # these fakes are CLIs; the default ollama path is the HTTP tool loop


SLOW = """#!{py}
import sys, time
if "--version" in sys.argv:
    print("1.0"); sys.exit(0)
time.sleep(30)
"""


@pytest.mark.parametrize(
    "make, streaming",
    [(AgyAdapter, True), (AgyAdapter, False), (OllamaAdapter, True), (OllamaAdapter, False), (GeminiAdapter, False)],
)
def test_wall_limit_is_a_cap_stop(tmp_path: Path, make, streaming: bool):
    exe = tmp_path / "fake"
    exe.write_text(SLOW.format(py=sys.executable))
    exe.chmod(0o755)
    kw = {"on_delta": lambda _d: None} if streaming else {}
    res = make(binary=str(exe)).run("hi", tmp_path, Budget(max_seconds=1), **kw)
    assert res.stopped_reason == "turn_cap"
    assert "1s" in res.stopped_detail


def test_cancel_is_not_a_cap_stop(tmp_path: Path):
    import threading

    exe = tmp_path / "fake"
    exe.write_text(SLOW.format(py=sys.executable))
    exe.chmod(0o755)
    ev = threading.Event()
    threading.Timer(0.3, ev.set).start()
    res = AgyAdapter(binary=str(exe)).run("hi", tmp_path, Budget(max_seconds=60), on_delta=lambda _d: None, cancel_event=ev)
    assert res.exit_code == 130
    assert res.stopped_reason == ""
