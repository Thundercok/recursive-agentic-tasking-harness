"""Claude without streaming: an implausible total_cost_usd is dropped like a streamed one."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.adapters.claude_code import ClaudeCodeAdapter

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

FAKE = """#!{py}
import sys
if "--version" in sys.argv:
    print("2.0.0"); sys.exit(0)
print('{{"type":"result","result":"done","session_id":"s1","total_cost_usd":{cost},"usage":{{"input_tokens":10}}}}')
"""


@pytest.mark.parametrize("cost, want", [("Infinity", None), ("1e9", None), ("-1", None), ("0.25", 0.25)])
def test_json_mode_cost_is_sanity_checked(tmp_path: Path, monkeypatch, cost: str, want):
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    monkeypatch.delenv("RAT_MAX_RUN_COST_USD", raising=False)
    exe = tmp_path / "claude"
    exe.write_text(FAKE.format(py=sys.executable, cost=cost))
    exe.chmod(0o755)
    res = ClaudeCodeAdapter(binary=str(exe)).run("hi", tmp_path, Budget(max_seconds=10))
    assert res.cost_usd == want
