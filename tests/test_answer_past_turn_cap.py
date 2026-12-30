"""The model call that writes the answer may be the one that crosses the turn cap. That run is finished, not cut off:
it was stopped one line before its `result`, saved as rejected, and the web app showed a finished job as failed."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from rat.adapters.agy import AgyStreamReducer
from rat.adapters.base import Budget
from rat.adapters.claude_code import ClaudeCodeAdapter

CAP = Budget(max_seconds=30, turn_token_cap=50_000)


def _agy(tmp_path: Path) -> AgyStreamReducer:
    return AgyStreamReducer(prompt="x", workdir=tmp_path, budget=CAP, t0=0.0)


def _reply(index: int, tokens: int, text: str = "", state: str = "DONE") -> dict:
    step = {"step_type": "agent_response", "step_index": index, "state": state, "usage": {"input_tokens": tokens, "output_tokens": 1}}
    return {"event": "step_update", "step_update": {**step, **({"text_delta": text} if text else {})}}


def _text(index: int, text: str) -> dict:
    return {"event": "step_update", "step_update": {"step_type": "agent_response", "step_index": index, "state": "ACTIVE", "text_delta": text}}


TOOL = {"event": "step_update", "step_update": {"step_type": "tool", "tool_name": "run_command", "state": "ACTIVE", "step_index": 3}}


def test_agy_answer_that_crosses_the_cap_is_finished(tmp_path: Path) -> None:
    r = _agy(tmp_path)
    assert r.feed_event(_reply(1, 40_000)) == "continue"
    r.feed_event(_text(2, "All done."))
    assert r.feed_event(_reply(2, 40_000)) == "continue"
    assert r.feed_event({"event": "result", "result": {"response": "All done.", "usage": {"total_tokens": 80_002}}}) == "done"
    s = r.finalize()
    assert (s.stopped_reason, s.response_text) == ("", "All done.")


def test_agy_still_stops_when_it_goes_on_working(tmp_path: Path) -> None:
    r = _agy(tmp_path)
    r.feed_event(_reply(1, 40_000))
    r.feed_event(_text(2, "Next I edit the file."))
    assert r.feed_event(_reply(2, 40_000)) == "continue"  # it may have been the answer
    assert r.feed_event(TOOL) == "stop"  # it was not
    assert r.finalize().stopped_reason == "turn_cap"


def test_agy_stops_at_once_without_text(tmp_path: Path) -> None:
    r = _agy(tmp_path)
    r.feed_event(_text(1, "I look at the file."))
    r.feed_event(_reply(1, 40_000))
    assert r.feed_event(_reply(2, 40_000)) == "stop"


FAKE_CLAUDE = """#!{py}
import json, sys
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
for i, blk in enumerate({blocks}):
    print(json.dumps({{"type": "assistant", "session_id": "s1", "message": {{"id": f"m{{i}}", "role": "assistant",
        "usage": {{"input_tokens": 40000, "output_tokens": 1}}, "content": [blk]}}}}), flush=True)
print(json.dumps({{"type": "result", "result": "All done.", "is_error": False, "session_id": "s1"}}), flush=True)
"""
READ = {"type": "tool_use", "id": "t", "name": "Read", "input": {"file_path": "a.py"}}
SAY = {"type": "text", "text": "All done."}


@pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")
@pytest.mark.parametrize(("blocks", "stopped"), [([READ, SAY], ""), ([READ, SAY, READ], "turn_cap"), ([READ, READ], "turn_cap")])
def test_claude_answer_that_crosses_the_cap(tmp_path: Path, monkeypatch, blocks: list[dict], stopped: str) -> None:
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe = tmp_path / "claude"
    exe.write_text(FAKE_CLAUDE.format(py=sys.executable, blocks=json.loads(json.dumps(blocks))))
    exe.chmod(0o755)
    res = ClaudeCodeAdapter(binary=str(exe)).run("go", tmp_path, CAP, on_delta=lambda _d: None)
    assert res.stopped_reason == stopped
    if not stopped:
        assert (res.exit_code, res.response_text) == (0, "All done.")


FAKE_CLAUDE_IDS = FAKE_CLAUDE.replace('for i, blk in enumerate({blocks}):', 'for i, blk in {blocks}:')
THINK = {"type": "thinking", "thinking": "ok, done", "signature": "x"}


@pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")
@pytest.mark.parametrize(("events", "stopped"), [
    ([("m0", READ), ("m1", THINK), ("m1", SAY)], ""),  # thinking arrives as its own event of the answer's message
    ([("m0", READ), ("m1", THINK), ("m1", READ)], "turn_cap"),
])
def test_claude_thinking_before_the_answer_does_not_use_up_its_way_past_the_cap(tmp_path: Path, monkeypatch, events, stopped) -> None:
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe = tmp_path / "claude"
    exe.write_text(FAKE_CLAUDE_IDS.format(py=sys.executable, blocks=events))
    exe.chmod(0o755)
    res = ClaudeCodeAdapter(binary=str(exe)).run("go", tmp_path, CAP, on_delta=lambda _d: None)
    assert res.stopped_reason == stopped
    if not stopped:
        assert res.response_text == "All done."
