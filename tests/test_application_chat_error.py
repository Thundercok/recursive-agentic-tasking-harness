"""Web chat fallback: a local rat run that fails says why (the agent's own error), not ok with an empty answer."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

FAKE = """#!{py}
import sys
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
sys.stderr.write("Error: Claude Code is not logged in. Run 'claude /login'.\\n"); sys.exit(1)
"""


def test_failed_chat_run_reports_the_agent_error(tmp_path: Path):
    bindir = tmp_path / "bin"
    bindir.mkdir()
    exe = bindir / "claude"
    exe.write_text(FAKE.format(py=sys.executable))
    exe.chmod(0o755)
    ws = tmp_path / "ws"
    ws.mkdir()
    root = Path(__file__).resolve().parent.parent
    env = {**os.environ, "PATH": f"{bindir}{os.pathsep}{os.environ['PATH']}", "RAT_STATE_DIR": str(tmp_path / "st"),
           "PYTHONPATH": str(root), "RAT_CLAUDE_HELPERS": "0"}
    payload = {"prompt": "hi", "agent": "claude", "workdir": str(ws), "format": "chat", "useWorktree": False,
               "expandAttachments": False}
    out = subprocess.run([sys.executable, "-m", "rat.application"], input=json.dumps(payload), capture_output=True,
                         text=True, env=env, cwd=root, timeout=120)
    data = json.loads(out.stdout.strip().splitlines()[-1])
    assert data["ok"] is False
    assert "not logged in" in data["error"]


FAKE_TEXT_ERROR = """#!{py}
import json, sys
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
print(json.dumps({{"type": "result", "subtype": "error", "is_error": True,
                  "result": "Authentication error: Claude Code is not signed in", "session_id": "s1"}}))
sys.exit(1)
"""


def test_failed_run_that_printed_its_error_as_text_is_not_an_ok_reply(tmp_path: Path):
    bindir = tmp_path / "bin"
    bindir.mkdir()
    exe = bindir / "claude"
    exe.write_text(FAKE_TEXT_ERROR.format(py=sys.executable))
    exe.chmod(0o755)
    ws = tmp_path / "ws"
    ws.mkdir()
    root = Path(__file__).resolve().parent.parent
    env = {**os.environ, "PATH": f"{bindir}{os.pathsep}{os.environ['PATH']}", "RAT_STATE_DIR": str(tmp_path / "st"),
           "PYTHONPATH": str(root), "RAT_CLAUDE_HELPERS": "0"}
    payload = {"prompt": "hi", "agent": "claude", "workdir": str(ws), "format": "chat", "useWorktree": False,
               "expandAttachments": False}
    out = subprocess.run([sys.executable, "-m", "rat.application"], input=json.dumps(payload), capture_output=True,
                         text=True, env=env, cwd=root, timeout=120)
    data = json.loads(out.stdout.strip().splitlines()[-1])
    assert data["ok"] is False, data
    assert "not signed in" in data["error"]
