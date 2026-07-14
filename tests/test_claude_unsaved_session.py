"""A Claude run made with --no-session-persistence returns no conversation id, so the next turn does not
`--resume` a session claude never saved (it fails with "No conversation found")."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.adapters.claude_code import ClaudeCodeAdapter

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

FAKE_CLAUDE = """#!{py}
import sys, json
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
a = sys.argv[1:]
sid = a[a.index("--session-id") + 1] if "--session-id" in a else "unsaved-123"  # claude reports an id either way
print(json.dumps({{"type": "result", "session_id": sid, "result": "ok"}}))
"""


def _exe(tmp_path: Path, monkeypatch) -> str:
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe = tmp_path / "claude"
    exe.write_text(FAKE_CLAUDE.format(py=sys.executable))
    exe.chmod(0o755)
    return str(exe)


@pytest.mark.parametrize("streaming", [False, True])
def test_unsaved_session_returns_no_conversation_id(tmp_path: Path, monkeypatch, streaming: bool):
    kw = {"on_delta": lambda _d: None} if streaming else {}
    res = ClaudeCodeAdapter(binary=_exe(tmp_path, monkeypatch)).run("hi", tmp_path, Budget(max_seconds=30), **kw)
    assert res.exit_code == 0
    assert res.conversation_id is None


@pytest.mark.parametrize("streaming", [False, True])
def test_saved_session_keeps_conversation_id(tmp_path: Path, monkeypatch, streaming: bool):
    kw = {"on_delta": lambda _d: None} if streaming else {}
    ad = ClaudeCodeAdapter(binary=_exe(tmp_path, monkeypatch), persist_session=True)
    res = ad.run("hi", tmp_path, Budget(max_seconds=30), **kw)
    assert res.exit_code == 0
    assert res.conversation_id and res.conversation_id != "unsaved-123"
