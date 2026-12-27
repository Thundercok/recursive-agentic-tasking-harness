"""Workspace containment of the tool loop's file tools, and state files written by more than one writer."""
from __future__ import annotations

import os
import threading
from pathlib import Path

import pytest

from rat import tool_loop
from rat.rules import Rule, load_rules, save_rules
from rat.tool_loop import ToolCall, execute_tool


@pytest.fixture
def ws(tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    (work / "inside.txt").write_text("hello\n")
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.txt").write_text("TOP SECRET\n")
    return work, outside


@pytest.mark.parametrize("rel", ["../outside/secret.txt", "{outside}/secret.txt", "./../outside/secret.txt",
                                 "sub/../../outside/secret.txt"])
def test_read_file_never_leaves_the_workspace(ws, rel):
    work, outside = ws
    out, ok, _, _ = execute_tool(ToolCall("read_file", {"path": rel.format(outside=outside)}), work)
    assert not ok and "TOP SECRET" not in out


def test_a_symlink_inside_the_workspace_does_not_lead_out(ws):
    work, outside = ws
    (work / "link").symlink_to(outside, target_is_directory=True)
    out, ok, _, _ = execute_tool(ToolCall("read_file", {"path": "link/secret.txt"}), work)
    assert not ok and "TOP SECRET" not in out
    out, ok, _, _ = execute_tool(ToolCall("write_file", {"path": "link/planted.txt", "content": "x"}), work)
    assert not ok and not (outside / "planted.txt").exists()


def test_edit_and_write_refuse_absolute_paths_outside(ws):
    work, outside = ws
    out, ok, _, _ = execute_tool(
        ToolCall("edit_file", {"path": str(outside / "secret.txt"), "old_text": "TOP", "new_text": "NO"}), work)
    assert not ok
    assert (outside / "secret.txt").read_text() == "TOP SECRET\n"


def test_search_scope_cannot_name_a_folder_outside(ws):
    work, outside = ws
    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "SECRET", "path": "../outside"}), work)
    assert not ok and "TOP SECRET" not in out


def test_run_command_is_not_scoped_to_the_workspace(ws):
    """The system prompt says the tools are "scoped to the workspace"; run_command is only started there."""
    work, outside = ws
    out, ok, _, _ = execute_tool(ToolCall("run_command", {"cmd": f"cat {outside / 'secret.txt'}"}), work)
    assert "TOP SECRET" in out  # documents the gap: shell=True, cwd only (finding RAT-07)
    assert "scoped to the workspace" in tool_loop.DEFAULT_SYSTEM_PROMPT


def test_two_writers_saving_rules_at_once_never_crash(tmp_path):
    """save_rules writes `.rat/rules.tmp` then replaces; two shells adding a rule at once share that temp file."""
    rules = [Rule(kind="pattern", files="*.py", match=r"print\(", message="no prints")]
    errors: list[BaseException] = []

    def writer() -> None:
        for _ in range(200):
            try:
                save_rules(tmp_path, rules)
            except BaseException as exc:  # noqa: BLE001 - counted below
                errors.append(exc)

    threads = [threading.Thread(target=writer) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors, f"{len(errors)} of 1200 saves failed; first: {errors[0]!r}"
    assert load_rules(tmp_path) == rules
