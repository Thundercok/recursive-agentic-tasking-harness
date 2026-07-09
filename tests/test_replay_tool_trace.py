"""/replay and the live tool line cope with tool calls that carry no path or command text."""
from __future__ import annotations

import json
from pathlib import Path

from rat.adapters.claude_code import summarize_claude_tool_stats
from rat.commands.cmd_replay import _extract_tool_trace


def _ev(name, inp):
    return json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": name, "input": inp}]}})


def test_tool_with_no_path_or_command():
    assert _extract_tool_trace(_ev("TodoWrite", {"todos": [{"content": "x"}]})) == ["TodoWrite"]
    assert _extract_tool_trace(_ev("Bash", {"command": "   \n"})) == ["Bash"]
    assert _extract_tool_trace(_ev("Read", {"file_path": "a.py"})) == ["Read: a.py"]


def test_blank_bash_command_in_the_live_line(tmp_path: Path):
    assert summarize_claude_tool_stats("Bash", {"command": "  \n "}, tmp_path) == ("run", "", 0, 0)
    assert summarize_claude_tool_stats("Bash", {"command": "ls\nls -l"}, tmp_path)[1] == "ls"
