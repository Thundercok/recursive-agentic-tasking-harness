"""A claude run killed at the wall limit is a cap stop (paused), not a rejected failure."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.adapters.claude_code import ClaudeCodeAdapter

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

FAKE_CLAUDE = """#!{py}
import sys, time
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
time.sleep(60)
"""


@pytest.mark.parametrize("streaming", [False, True])
def test_wall_timeout_is_a_turn_cap_stop(tmp_path: Path, monkeypatch, streaming: bool):
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe = tmp_path / "claude"
    exe.write_text(FAKE_CLAUDE.format(py=sys.executable))
    exe.chmod(0o755)
    kw = {"on_delta": lambda _d: None} if streaming else {}
    res = ClaudeCodeAdapter(binary=str(exe)).run("hi", tmp_path, Budget(max_seconds=1), **kw)
    assert res.stopped_reason == "turn_cap"
    assert "1s" in (res.stopped_detail or "")
