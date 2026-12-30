"""Claude Code sends its tools' definitions on every call. RAT's turns had never called 16 of the 26 in 2,075 runs, and those were
18k of the 30k tokens that a new thread starts with (measured 2026-12-30)."""
from __future__ import annotations

import pytest

from rat.adapters.claude_code import _tool_args

USED = {"Bash", "Read", "Edit", "Write", "Grep", "Glob", "WebFetch", "WebSearch", "Task", "Agent", "TaskStop", "Monitor", "ToolSearch",
        "ScheduleWakeup", "ExitPlanMode"}


@pytest.fixture(autouse=True)
def _plain(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("RAT_CLAUDE_TOOLS", "RAT_CLAUDE_USER"):
        monkeypatch.delenv(name, raising=False)


def test_only_tools_that_no_turn_has_used_are_left_out() -> None:
    flag, names = _tool_args()
    assert flag == "--disallowedTools"
    assert {"Artifact", "CronCreate", "EnterWorktree"} <= set(names.split(","))
    assert not USED & set(names.split(","))


@pytest.mark.parametrize("name, value", [("RAT_CLAUDE_TOOLS", "all"), ("RAT_CLAUDE_USER", "1")])
def test_all_tools_on_request(name: str, value: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(name, value)
    assert _tool_args() == []
