"""Web chat fallback: a local run that rat stopped (loop guard) or that was cancelled (exit 130) is a stopped reply,
not an error, and its partial answer is not passed off as the error message. Real failures stay errors."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from rat.adapters.base import AgentResult
from rat.outcomes import TurnOutcome
from rat.verifier import VerificationReport

FAKE_LOOP = """#!{py}
import json, sys, time
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
print(json.dumps({{"type": "system", "session_id": "s1"}}), flush=True)
print(json.dumps({{"type": "assistant", "message": {{"content": [{{"type": "text", "text": "Half an answer so far."}}]}}}}), flush=True)
for _ in range(8):
    print(json.dumps({{"type": "assistant", "message": {{"content": [{{"type": "tool_use", "name": "Bash",
                                                                   "input": {{"command": "ls"}}}}]}}}}), flush=True)
time.sleep(30)
"""


@pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")
def test_a_loop_guard_stop_is_a_stopped_reply_not_an_error(tmp_path: Path):
    bindir = tmp_path / "bin"
    bindir.mkdir()
    exe = bindir / "claude"
    exe.write_text(FAKE_LOOP.format(py=sys.executable))
    exe.chmod(0o755)
    ws = tmp_path / "ws"
    ws.mkdir()
    root = Path(__file__).resolve().parent.parent
    env = {**os.environ, "PATH": f"{bindir}{os.pathsep}{os.environ['PATH']}", "RAT_STATE_DIR": str(tmp_path / "st"),
           "PYTHONPATH": str(root), "RAT_CLAUDE_HELPERS": "0", "RAT_CLAUDE_LOOP_LIMIT": "3"}
    payload = {"prompt": "hi", "agent": "claude", "workdir": str(ws), "format": "chat", "useWorktree": False,
               "expandAttachments": False}
    out = subprocess.run([sys.executable, "-m", "rat.application"], input=json.dumps(payload), capture_output=True,
                         text=True, env=env, cwd=root, timeout=120)
    data = json.loads(out.stdout.strip().splitlines()[-1])
    assert data["ok"] is True, data
    assert data["stopped"] == "loop_guard"
    assert "Bash" in data["stoppedDetail"]
    assert data["response"] == "Half an answer so far."
    assert out.returncode == 0


def chat_output(winner):
    from rat.application import chat_output as out  # noqa: PLC0415  (the subprocess test above runs without it)
    return out(winner)


def _winner(exit_code: int, text: str, stopped: str = "", stderr: str = "") -> TurnOutcome:
    res = AgentResult(stdout="", stderr=stderr, exit_code=exit_code, diff="", agent_name="claude", tokens=7,
                      stopped_reason=stopped)
    return TurnOutcome("t", res, VerificationReport(status="verified"), Path("raw"), text)


def test_a_cancelled_run_is_stopped_and_keeps_its_partial_answer():
    data, code = chat_output(_winner(130, "partial"))
    assert code == 0 and data["ok"] is True and data["stopped"] == "cancelled" and data["response"] == "partial"
    assert "error" not in data


def test_a_real_failure_is_still_an_error():
    data, code = chat_output(_winner(1, "", stderr="Error: not logged in"))
    assert code == 1 and data["ok"] is False and "not logged in" in data["error"]
    data, code = chat_output(_winner(1, "Authentication error"))
    assert code == 1 and data["ok"] is False and data["error"] == "Authentication error"


def test_a_good_run_and_a_cap_stop_are_replies():
    data, code = chat_output(_winner(0, "done"))
    assert (code, data["ok"], data["response"]) == (0, True, "done") and "stopped" not in data
    data, code = chat_output(_winner(1, "half", stopped="turn_cap"))
    assert (code, data["ok"], data["response"]) == (0, True, "half")
