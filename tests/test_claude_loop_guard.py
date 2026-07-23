"""Loop-guardrail tests for Claude Code streaming runs."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from unittest.mock import patch

from rat.adapters.base import Budget
from rat.adapters.claude_code import ClaudeCodeAdapter, _claude_loop_limit, _tool_call_sig


def test_tool_call_sig_is_order_independent() -> None:
    assert _tool_call_sig("Edit", {"a": 1, "b": 2}) == _tool_call_sig("Edit", {"b": 2, "a": 1})
    assert _tool_call_sig("Edit", {"a": 1}) != _tool_call_sig("Bash", {"a": 1})


def test_claude_loop_limit_env_parsing(monkeypatch) -> None:
    monkeypatch.delenv("RAT_CLAUDE_LOOP_LIMIT", raising=False)
    assert _claude_loop_limit() == 4
    monkeypatch.setenv("RAT_CLAUDE_LOOP_LIMIT", "0")
    assert _claude_loop_limit() == 0
    monkeypatch.setenv("RAT_CLAUDE_LOOP_LIMIT", "bad")
    assert _claude_loop_limit() == 4
    monkeypatch.setenv("RAT_CLAUDE_LOOP_LIMIT", "3")
    assert _claude_loop_limit() == 3


def test_loop_guard_stops_repeated_identical_tool_calls(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_CLAUDE_LOOP_LIMIT", "3")
    fake = tmp_path / "fake_claude.py"
    ev = json.dumps({
        "type": "assistant",
        "message": {
            "content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": "a.py", "old_string": "x", "new_string": "y"}}],
            "usage": {"input_tokens": 100, "output_tokens": 10},
        },
    })
    fake.write_text(
        f"import time\n"
        f"for _ in range(10):\n"
        f"    print({ev!r}, flush=True)\n"
        f"time.sleep(5)\n",
        encoding="utf-8",
    )
    adapter = ClaudeCodeAdapter(binary=sys.executable)
    orig_popen = __import__("subprocess").Popen

    def _run_fake(cmd, **kw):
        return orig_popen([sys.executable, str(fake)], **kw)

    with patch("rat.adapters.claude_code.lifeline.popen", side_effect=_run_fake):
        res = adapter.run(
            "test",
            tmp_path,
            Budget(max_seconds=10, max_tokens=100_000),
            on_tool=lambda *a, **k: None,
        )
    assert res.stopped_reason == "loop_guard"
    assert "Edit" in res.stopped_detail
    assert "3×" in res.stopped_detail


def test_polling_a_background_shell_is_not_a_loop(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_CLAUDE_LOOP_LIMIT", "3")
    fake = tmp_path / "fake_claude.py"
    poll = json.dumps({"type": "assistant", "message": {
        "content": [{"type": "tool_use", "name": "BashOutput", "input": {"bash_id": "bash_1"}}],
        "usage": {"input_tokens": 100, "output_tokens": 10},
    }})
    done = json.dumps({"type": "result", "subtype": "success", "result": "tests pass", "session_id": "s1"})
    fake.write_text(f"for _ in range(6):\n    print({poll!r}, flush=True)\nprint({done!r}, flush=True)\n", encoding="utf-8")
    orig_popen = __import__("subprocess").Popen
    with patch("rat.adapters.claude_code.lifeline.popen", side_effect=lambda cmd, **kw: orig_popen([sys.executable, str(fake)], **kw)):
        res = ClaudeCodeAdapter(binary=sys.executable).run(
            "test", tmp_path, Budget(max_seconds=10, max_tokens=100_000), on_tool=lambda *a, **k: None,
        )
    assert res.stopped_reason != "loop_guard"
    assert res.exit_code == 0 and "tests pass" in res.response_text


def test_turn_card_says_rat_stopped_a_loop(tmp_path: Path) -> None:
    import re

    from rat.adapters.base import AgentResult
    from rat.outcomes import TurnOutcome
    from rat.ui.blocks import format_turn_footer
    from rat.verifier import VerificationReport

    res = AgentResult(stdout="", stderr="", exit_code=-15, diff="", agent_name="claude", wall_seconds=1.0,
                      stopped_reason="loop_guard", stopped_detail="repeated identical Edit call 4×")
    out = TurnOutcome("t1", res, VerificationReport(status="rejected"), tmp_path / "raw.json", "")
    text = re.sub(r"\x1b\[[0-9;]*m", "", format_turn_footer(out, width=100))
    assert "stopped by rat" in text and "Edit call 4×" in text
