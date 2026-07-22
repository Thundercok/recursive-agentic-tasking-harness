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


FAKE_FORK = """#!{py}
import sys, json
a = sys.argv[1:]
open({log!r}, "a").write(json.dumps(a) + "\\n")
sid = "forked-456" if "--fork-session" in a else a[a.index("--resume") + 1]
print(json.dumps({{"type": "result", "session_id": sid, "result": "ok"}}))
"""


def test_fork_resumes_a_copy_and_returns_the_new_id(tmp_path: Path, monkeypatch):
    from rat.turn_adapter import build_adapter

    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe, log = tmp_path / "claude", tmp_path / "argv.jsonl"
    exe.write_text(FAKE_FORK.format(py=sys.executable, log=str(log)))
    exe.chmod(0o755)
    adp, conv = build_adapter("claude", None, None, "fork:explore-123", "build", True,
                              lambda *_a, **kw: ClaudeCodeAdapter(binary=str(exe), **kw))
    assert conv == "explore-123"
    res = adp.run("leaf", tmp_path, Budget(max_seconds=30))
    argv = __import__("json").loads(log.read_text().splitlines()[0])
    assert argv[argv.index("--resume") + 1] == "explore-123" and "--fork-session" in argv
    assert "--no-session-persistence" not in argv
    assert res.conversation_id == "forked-456"


def test_fork_on_a_lane_without_sessions_starts_fresh():
    from rat.turn_adapter import build_adapter

    class _Other:
        def __init__(self, **kw):
            self.kw = kw

    adp, conv = build_adapter("codex", None, None, "fork:explore-123", "build", True, lambda *_a, **kw: _Other(**kw))
    assert conv is None and adp.kw["conversation_id"] is None
