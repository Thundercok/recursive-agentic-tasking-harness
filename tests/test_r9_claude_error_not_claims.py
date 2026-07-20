"""A Claude CLI error result (is_error) is not the agent's report: its numbers must not be flagged as unverified."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.adapters.claude_code import ClaudeCodeAdapter
from rat.verifier import verify_result

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

FAKE = """#!{py}
import json, sys
if "--version" in sys.argv:
    print("2.0.0"); sys.exit(0)
if "--input-format" in sys.argv:
    sys.stdin.readline()
print(json.dumps({{"type": "result", "subtype": "success", "is_error": True, "session_id": "s1",
                  "result": "Claude AI usage limit reached|1797500000", "usage": {{"input_tokens": 1}}}}), flush=True)
sys.exit(1)
"""


@pytest.mark.parametrize("stream", [False, True])
def test_error_result_carries_no_claims(tmp_path: Path, monkeypatch, stream: bool):
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe = tmp_path / "claude"
    exe.write_text(FAKE.format(py=sys.executable))
    exe.chmod(0o755)
    kw = {"on_delta": lambda s: None} if stream else {}
    res = ClaudeCodeAdapter(binary=str(exe)).run("hi", tmp_path, Budget(max_seconds=10), **kw)
    assert res.exit_code == 1
    assert "usage limit" in res.response_text
    assert res.reported_claims == []
    assert verify_result(res).unsupported_claims == []
