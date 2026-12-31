"""A local (Ollama) turn reads what the user attached in the Desk: the files live in the state's attachments and
images folders, outside the workspace, and read_file answered "path escapes workspace". Reading there is allowed;
writing there, traversal out of them and links out of them are not."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.tool_loop import ModelReply, ToolCall, execute_tool, run_tool_loop


@pytest.fixture()
def state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    st = tmp_path / "state"
    (st / "attachments").mkdir(parents=True)
    (st / "images").mkdir()
    (st / "wakeup_state.json").write_text('{"secret": 1}\n', encoding="utf-8")
    monkeypatch.setenv("RAT_STATE_DIR", str(st))
    return st


@pytest.fixture()
def work(tmp_path: Path) -> Path:
    w = tmp_path / "work"
    w.mkdir()
    return w


def test_read_file_reads_an_attached_file(state: Path, work: Path) -> None:
    att = state / "attachments" / "58100dc8fc06562c-My notes.md"
    att.write_text("first line\nsecond line\n", encoding="utf-8")
    out, ok, _, _ = execute_tool(ToolCall("read_file", {"path": str(att)}), work)
    assert ok, out
    assert "1: first line" in out and "2: second line" in out


def test_read_file_reads_in_the_images_folder(state: Path, work: Path) -> None:
    img = state / "images" / "notes.txt"
    img.write_text("ok\n", encoding="utf-8")
    out, ok, _, _ = execute_tool(ToolCall("read_file", {"path": str(img)}), work)
    assert ok and "1: ok" in out


def test_a_tool_loop_turn_reads_the_attachment(state: Path, work: Path) -> None:
    att = state / "attachments" / "abc-Budget 2026.csv"
    att.write_text("a,b\n1,2\n", encoding="utf-8")
    replies = iter([
        ModelReply(tool_calls=[ToolCall("read_file", {"path": str(att)})], tokens=10),
        ModelReply(text="Two columns.", tokens=5),
    ])
    res = run_tool_loop("summarize " + str(att), work, Budget(max_steps=4, max_seconds=10), lambda m, t: next(replies))
    assert res.exit_code == 0
    assert [e.ok for e in res.trace] == [True]


@pytest.mark.parametrize("rel", [
    "attachments/../wakeup_state.json",
    "images/../wakeup_state.json",
    "wakeup_state.json",
    "attachments",
])
def test_nothing_else_in_the_state_folder_reads(state: Path, work: Path, rel: str) -> None:
    out, ok, _, _ = execute_tool(ToolCall("read_file", {"path": f"{state}/{rel}"}), work)
    assert not ok
    assert "secret" not in out


def test_a_link_out_of_the_attachments_folder_is_refused(state: Path, work: Path, tmp_path: Path) -> None:
    outside = tmp_path / "outside.txt"
    outside.write_text("outside secret\n", encoding="utf-8")
    (state / "attachments" / "x-link.txt").symlink_to(outside)
    (state / "images" / "y-link.txt").symlink_to(state / "wakeup_state.json")
    for p in (state / "attachments" / "x-link.txt", state / "images" / "y-link.txt"):
        out, ok, _, _ = execute_tool(ToolCall("read_file", {"path": str(p)}), work)
        assert not ok and "secret" not in out


@pytest.mark.parametrize("tool,args", [
    ("write_file", {"content": "x"}),
    ("edit_file", {"old_text": "first", "new_text": "changed"}),
])
def test_attachments_stay_read_only(state: Path, work: Path, tool: str, args: dict) -> None:
    att = state / "attachments" / "a-notes.md"
    att.write_text("first\n", encoding="utf-8")
    out, ok, _, _ = execute_tool(ToolCall(tool, {"path": str(att), **args}), work)
    assert not ok and "escapes workspace" in out
    assert att.read_text(encoding="utf-8") == "first\n"


def test_search_stays_in_the_workspace(state: Path, work: Path) -> None:
    (state / "attachments" / "a-notes.md").write_text("needle\n", encoding="utf-8")
    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "needle", "path": str(state / "attachments")}), work)
    assert "a-notes.md" not in out
