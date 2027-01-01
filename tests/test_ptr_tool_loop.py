"""The pointer tools in the Ollama tool loop and the pointer hint in the prompt, on only with RAT_PTR=1."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.prompt_cache import POINTER_TOOLS_HINT, assemble_cache_stable_prompt
from rat.ptr.objects import ObjectStore
from rat.tool_loop import READ_ONLY_TOOLS, TOOL_SCHEMAS, ModelReply, ToolCall, execute_tool, run_tool_loop

TODAY = ["read_file", "edit_file", "write_file", "run_command", "search"]
PTR = ["ptr_deref", "ptr_peek", "ptr_grep", "ptr_ask", "ptr_diff", "ptr_report"]


@pytest.fixture
def store_env(tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_PTR_STORE", str(tmp_path / "store"))
    return tmp_path / "store"


def _offered(tmp_path: Path, **kw) -> list[str]:
    seen: list[list[str]] = []

    def model(messages, tools):
        seen.append([t["function"]["name"] for t in tools])
        return ModelReply(text="done")

    run_tool_loop("x", tmp_path, Budget(max_steps=2, max_seconds=10), model, **kw)
    return seen[0]


def test_ptr_tools_absent_without_flag(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_PTR", raising=False)
    assert _offered(tmp_path) == TODAY
    assert _offered(tmp_path, tools=READ_ONLY_TOOLS) == ["read_file", "search"]
    out, ok, _, _ = execute_tool(ToolCall("ptr_deref", {"ptr": "ptr://blob/sha256:12345678"}), tmp_path)
    assert not ok and "unknown tool" in out


def test_ptr_tools_offered_and_dispatched_with_flag(tmp_path, monkeypatch, store_env):
    monkeypatch.setenv("RAT_PTR", "1")
    assert _offered(tmp_path) == TODAY + PTR
    assert _offered(tmp_path, tools=READ_ONLY_TOOLS) == ["read_file", "search", "ptr_deref", "ptr_peek", "ptr_grep"]
    with ObjectStore(store_env) as s:
        oid = s.put_blob("the blob text\n", "text")
    replies = iter([ModelReply(tool_calls=[ToolCall("ptr_deref", {"ptr": f"ptr://blob/{oid[:20]}"})]),
                    ModelReply(text="read it")])
    res = run_tool_loop("x", tmp_path, Budget(max_steps=4, max_seconds=10), lambda m, t: next(replies))
    assert res.exit_code == 0 and res.trace[0].ok and "the blob text" in res.trace[0].output
    out, ok, _, _ = execute_tool(ToolCall("ptr_put", {"data": "x", "kind": "text"}), tmp_path)
    assert not ok and "unknown tool" in out
    assert TOOL_SCHEMAS[-1]["function"]["name"] == "search"  # the module lists are never changed


FIXTURE = ("[REPLY STYLE: short]\n\nproject rules\n\n[STATE]\n\nturn 1\n\n"
           "mode: code\n\nradar\n\nCurrent user request:\nfix it")


def _prompt() -> str:
    return assemble_cache_stable_prompt(reply_style="short", project_instructions="project rules", state_block="[STATE]",
                                        history_block="turn 1", mode_notice="mode: code", radar_block="radar",
                                        user_prompt="fix it")


def test_prompt_hint_only_with_flag(monkeypatch):
    monkeypatch.delenv("RAT_PTR", raising=False)
    assert _prompt() == FIXTURE
    monkeypatch.setenv("RAT_PTR", "1")
    with_hint = _prompt()
    assert with_hint.count(POINTER_TOOLS_HINT) == 1
    assert with_hint.index("project rules") < with_hint.index(POINTER_TOOLS_HINT) < with_hint.index("[STATE]")
    assert with_hint.replace(POINTER_TOOLS_HINT + "\n\n", "") == FIXTURE
    assert len(POINTER_TOOLS_HINT.split()) <= 120
