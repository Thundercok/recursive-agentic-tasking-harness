"""A Claude task that starts with '-' (a markdown bullet, '--verbose ...') reaches claude as the prompt, not as an option."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.adapters.claude_code import ClaudeCodeAdapter

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake claude is a POSIX script")

# Like the real CLI's option parser: before `--`, a word that starts with '-' is an option, and an unknown one fails.
FAKE_CLAUDE = """#!{py}
import sys, json
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
args = sys.argv[1:]
positional = []
end = False
for a in args:
    if end:
        positional.append(a)
    elif a == "--":
        end = True
    elif a.startswith("-") and " " in a:
        sys.stderr.write("error: unknown option '%s'\\n" % a); sys.exit(1)
print(json.dumps({{"type": "result", "result": "got: " + (positional[-1] if positional else ""), "session_id": "s1"}}))
"""


@pytest.mark.parametrize("task", ["- fix the failing test in utils.py", "--verbose output is broken, fix it"])
def test_dash_task_is_the_prompt(tmp_path: Path, monkeypatch, task: str):
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe = tmp_path / "claude"
    exe.write_text(FAKE_CLAUDE.format(py=sys.executable))
    exe.chmod(0o755)
    res = ClaudeCodeAdapter(binary=str(exe), model="sonnet").run(task, tmp_path, Budget(max_seconds=30))
    assert res.exit_code == 0, res.stderr
    assert task in res.stdout


def test_dash_task_streaming(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    exe = tmp_path / "claude"
    exe.write_text(FAKE_CLAUDE.format(py=sys.executable))
    exe.chmod(0o755)
    task = "- fix it"
    res = ClaudeCodeAdapter(binary=str(exe), model="sonnet").run(task, tmp_path, Budget(max_seconds=30), on_delta=lambda _d: None)
    assert res.exit_code == 0, res.stderr
    assert task in res.stdout
