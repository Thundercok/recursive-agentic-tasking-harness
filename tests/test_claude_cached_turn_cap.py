"""Claude Code resends its ~25k-token system prompt as cache reads on every call: those must not trip the turn cap.

Before: the cap summed each call's full context, so a 120k routine cap stopped a Claude run after ~5 tool calls.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.adapters.claude_code import ClaudeCodeAdapter

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

FAKE_CLAUDE = """#!{py}
import json, sys
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
calls = {calls}
for i, usage in enumerate(calls):
    print(json.dumps({{"type": "assistant", "session_id": "s1", "message": {{
        "id": f"msg_{{i}}", "role": "assistant", "usage": usage,
        "content": [{{"type": "tool_use", "id": f"t{{i}}", "name": "Read", "input": {{"file_path": f"f{{i}}.py"}}}}]}}}}),
        flush=True)
print(json.dumps({{"type": "result", "result": "done", "is_error": False, "session_id": "s1"}}), flush=True)
"""


def _fake(tmp_path: Path, monkeypatch, calls: list[dict]) -> ClaudeCodeAdapter:
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe = tmp_path / "claude"
    exe.write_text(FAKE_CLAUDE.format(py=sys.executable, calls=json.dumps(calls)))
    exe.chmod(0o755)
    return ClaudeCodeAdapter(binary=str(exe))


def _cached(n: int, cache_read: int = 29_000) -> list[dict]:
    return [{"input_tokens": 2, "cache_creation_input_tokens": 500, "cache_read_input_tokens": cache_read,
             "output_tokens": 50} for _ in range(n)]


def test_cached_reads_do_not_trip_turn_cap(tmp_path: Path, monkeypatch) -> None:
    adapter = _fake(tmp_path, monkeypatch, _cached(8))
    res = adapter.run("go", tmp_path, Budget(max_seconds=30, turn_token_cap=120_000), on_delta=lambda _d: None)
    assert res.stopped_reason == ""
    assert res.exit_code == 0
    assert res.response_text == "done"


def test_uncached_burn_still_trips_turn_cap(tmp_path: Path, monkeypatch) -> None:
    calls = [{"input_tokens": 40_000, "output_tokens": 100} for _ in range(5)]
    adapter = _fake(tmp_path, monkeypatch, calls)
    res = adapter.run("go", tmp_path, Budget(max_seconds=30, turn_token_cap=120_000), on_delta=lambda _d: None)
    assert res.stopped_reason == "turn_cap"
    assert "120,000" in res.stopped_detail
