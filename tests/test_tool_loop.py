"""Unit tests for the provider-agnostic tool loop and RAT_OLLAMA_TOOLS=1 wiring."""
from __future__ import annotations

import threading
from pathlib import Path

from rat.adapters.base import Budget
from rat.adapters.ollama import OllamaAdapter
from rat.tool_loop import ModelReply, ToolCall, execute_tool, run_tool_loop


def test_file_tools_and_search(tmp_path: Path) -> None:
    out, ok, ins, dels = execute_tool(
        ToolCall("write_file", {"path": "sub/a.py", "content": "x = 1\ny = 2\n"}), tmp_path
    )
    assert ok and ins == 2 and dels == 0

    out, ok, _, _ = execute_tool(
        ToolCall("read_file", {"path": "sub/a.py", "start_line": 1, "end_line": 2}), tmp_path
    )
    assert ok and "1: x = 1" in out and "2: y = 2" in out

    out, ok, ins, dels = execute_tool(
        ToolCall("edit_file", {"path": "sub/a.py", "old_text": "y = 2", "new_text": "y = 42"}), tmp_path
    )
    assert ok and ins == 1 and dels == 1
    assert "y = 42" in (tmp_path / "sub/a.py").read_text(encoding="utf-8")

    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "y = 42"}), tmp_path)
    assert ok and "sub/a.py:2: y = 42" in out

    out, ok, _, _ = execute_tool(
        ToolCall("edit_file", {"path": "sub/a.py", "old_text": "missing", "new_text": "z"}), tmp_path
    )
    assert not ok and "not found" in out


def test_path_traversal_rejected(tmp_path: Path) -> None:
    out, ok, _, _ = execute_tool(ToolCall("write_file", {"path": "../escape.txt", "content": "nope"}), tmp_path)
    assert not ok and "escapes workspace" in out

    out, ok, _, _ = execute_tool(ToolCall("read_file", {"path": "../escape.txt"}), tmp_path)
    assert not ok and "escapes workspace" in out


def test_run_command_returns_exit_code_and_output(tmp_path: Path) -> None:
    out, ok, _, _ = execute_tool(ToolCall("run_command", {"cmd": "echo hi"}), tmp_path)
    assert ok and "exit_code=0" in out and "hi" in out

    out, ok, _, _ = execute_tool(ToolCall("run_command", {"cmd": "exit 3"}), tmp_path)
    assert not ok and "exit_code=3" in out


def test_run_tool_loop_multi_step_and_hooks(tmp_path: Path) -> None:
    replies = iter([
        ModelReply(tool_calls=[ToolCall("write_file", {"path": "hi.txt", "content": "hello\n"})], tokens=100),
        ModelReply(tool_calls=[ToolCall("read_file", {"path": "hi.txt"})], tokens=120),
        ModelReply(text="Created and verified hi.txt.", tokens=80),
    ])
    hooked: list[tuple[int, str, str]] = []
    deltas: list[str] = []

    res = run_tool_loop(
        "create hi.txt",
        tmp_path,
        Budget(max_steps=5, max_seconds=10),
        lambda messages, tools: next(replies),
        on_delta=deltas.append,
        on_tool=lambda step, verb, detail, tok, exact, elapsed, ins=0, dels=0: hooked.append((step, verb, detail)),
    )
    assert res.exit_code == 0
    assert res.steps == 3
    assert res.tokens == 300
    assert res.response_text == "Created and verified hi.txt."
    assert "".join(deltas) == "Created and verified hi.txt."
    assert hooked == [(1, "write", "hi.txt"), (2, "read", "hi.txt")]
    assert "[tool:write_file step=1 status=ok]" in res.evidence_text()
    assert "[tool:read_file step=2 status=ok]" in res.evidence_text()


def test_run_tool_loop_respects_max_steps_and_cancel(tmp_path: Path) -> None:
    res = run_tool_loop(
        "loop forever",
        tmp_path,
        Budget(max_steps=2, max_seconds=10),
        lambda messages, tools: ModelReply(tool_calls=[ToolCall("run_command", {"cmd": "echo tick"})], tokens=10),
    )
    assert res.steps == 2 and res.stopped_reason == "turn_cap" and res.exit_code == 1  # never a silent "verified"
    assert "tool step cap 2" in res.stopped_detail

    res_tok = run_tool_loop(
        "burn tokens",
        tmp_path,
        Budget(max_steps=5, max_seconds=10, turn_token_cap=50),
        lambda messages, tools: ModelReply(tool_calls=[ToolCall("run_command", {"cmd": "echo tick"})], tokens=60),
    )
    assert res_tok.exit_code == 1 and res_tok.stopped_reason == "turn_cap" and "token cap" in res_tok.stopped_detail

    res_calls = run_tool_loop(
        "too many calls",
        tmp_path,
        Budget(max_steps=5, max_seconds=10, max_model_calls=2),
        lambda messages, tools: ModelReply(tool_calls=[ToolCall("run_command", {"cmd": "echo tick"})], tokens=5),
    )
    assert res_calls.exit_code == 1 and res_calls.stopped_reason == "turn_cap" and "model call cap" in res_calls.stopped_detail

    cancel = threading.Event()
    cancel.set()
    res_c = run_tool_loop(
        "stop immediately",
        tmp_path,
        Budget(max_steps=5, max_seconds=10),
        lambda messages, tools: ModelReply(text="should not run"),
        cancel_event=cancel,
    )
    assert res_c.exit_code == 130 and res_c.stopped_reason == "cancelled"


def test_ollama_adapter_uses_tool_loop_by_default(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("RAT_OLLAMA_TOOLS", raising=False)
    replies = iter([
        ModelReply(tool_calls=[ToolCall("write_file", {"path": "note.txt", "content": "real tool\n"})], tokens=40),
        ModelReply(text="Done.", tokens=20),
    ])
    monkeypatch.setattr("rat.tool_loop.ollama_chat_caller", lambda model, endpoint, timeout: (lambda m, t: next(replies)))

    res = OllamaAdapter(binary="nonexistent", model="qwen3:4b-instruct").run(
        "write note.txt", tmp_path, Budget(max_steps=4, max_seconds=10)
    )
    assert res.exit_code == 0
    assert res.response_text == "Done."
    assert res.tokens == 60
    assert (tmp_path / "note.txt").read_text(encoding="utf-8") == "real tool\n"
    assert "[tool:write_file step=1 status=ok]" in res.stdout


def test_ollama_adapter_falls_back_to_cli_when_env_disabled(tmp_path: Path, monkeypatch) -> None:
    import stat
    import sys

    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "0")
    exe = tmp_path / "fake_ollama.py"
    exe.write_text(f"#!{sys.executable}\nimport sys\nsys.stdout.write(sys.stdin.read())\n", encoding="utf-8")
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    res = OllamaAdapter(binary=str(exe), model="m").run("hello", tmp_path, Budget(max_seconds=10))
    assert res.exit_code == 0
    assert "ollama-api" not in res.agent_version
    assert "hello" in res.stdout


def test_search_finds_untracked_files_and_dash_patterns(tmp_path: Path) -> None:
    import subprocess

    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / "new.py").write_text("def helper_fn():\n    return '-v flag'\n", encoding="utf-8")
    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "helper_fn"}), tmp_path)
    assert ok and "new.py:1" in out
    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "-v flag"}), tmp_path)
    assert ok and "new.py:2" in out


def test_cancel_and_wall_cap_do_not_wait_for_a_slow_model_call(tmp_path: Path) -> None:
    import threading
    import time

    def slow(messages, tools):
        time.sleep(5)
        return ModelReply(text="late")

    cancel = threading.Event()
    threading.Timer(0.3, cancel.set).start()
    t0 = time.monotonic()
    res = run_tool_loop("x", tmp_path, Budget(max_steps=3, max_seconds=30), slow, cancel_event=cancel)
    assert res.stopped_reason == "cancelled" and res.exit_code == 130 and time.monotonic() - t0 < 2

    t0 = time.monotonic()
    res = run_tool_loop("x", tmp_path, Budget(max_steps=3, max_seconds=0.5), slow)
    assert res.stopped_reason == "turn_cap" and res.exit_code == 1 and time.monotonic() - t0 < 2
