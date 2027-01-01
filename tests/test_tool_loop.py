"""Unit tests for the provider-agnostic tool loop and RAT_OLLAMA_TOOLS=1 wiring."""
from __future__ import annotations

import subprocess
import threading
from pathlib import Path

import pytest

from rat.adapters import get_adapter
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
    assert ok and "sub/a.py:2:y = 42" in out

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


def _scripted(monkeypatch, *calls: ToolCall) -> list[list[str]]:
    """The model makes `calls` one by one, then answers; returns the tool names it was offered on each step."""
    offered: list[list[str]] = []
    replies = iter([*(ModelReply(tool_calls=[c]) for c in calls), ModelReply(text="Done.")])

    def caller(messages, tools):
        offered.append([t["function"]["name"] for t in tools])
        return next(replies)

    monkeypatch.setattr("rat.tool_loop.ollama_chat_caller", lambda model, endpoint, timeout: caller)
    return offered


WRITES = (
    ToolCall("write_file", {"path": "new.txt", "content": "x"}),
    ToolCall("edit_file", {"path": "a.txt", "old_text": "one", "new_text": "two"}),
    ToolCall("run_command", {"cmd": "touch ran.txt"}),
)


@pytest.mark.parametrize("model", [None, "m"])  # get_adapter builds the adapter in two ways
@pytest.mark.parametrize("mode", ["plan", "ask", "architect"])
def test_read_only_modes_offer_and_run_only_tools_that_change_nothing(tmp_path: Path, monkeypatch, mode, model) -> None:
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "1")
    (tmp_path / "a.txt").write_text("one\n", encoding="utf-8")
    reads = (ToolCall("read_file", {"path": "a.txt"}), ToolCall("search", {"pattern": "one"}))
    offered = _scripted(monkeypatch, *WRITES, *reads)
    res = get_adapter("ollama", model=model, mode=mode).run("plan it", tmp_path, Budget(max_steps=8, max_seconds=10))
    assert res.response_text == "Done."
    assert offered == [["read_file", "search"]] * 6
    assert [(t["name"], t["ok"]) for t in res.tool_trace] == [
        ("write_file", False), ("edit_file", False), ("run_command", False), ("read_file", True), ("search", True)]
    assert [p.name for p in tmp_path.iterdir()] == ["a.txt"]
    assert (tmp_path / "a.txt").read_text(encoding="utf-8") == "one\n"


def test_build_mode_still_offers_and_runs_every_tool(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "1")
    offered = _scripted(monkeypatch, WRITES[0])
    get_adapter("ollama", model="m", mode="build").run("do it", tmp_path, Budget(max_steps=8, max_seconds=10))
    assert "write_file" in offered[0] and "run_command" in offered[0]
    assert (tmp_path / "new.txt").is_file()


def test_the_read_only_prompt_names_no_tool_that_is_not_offered(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "1")
    seen: list[str] = []

    def caller(messages, tools):
        seen.append(messages[0]["content"])
        return ModelReply(text="ok")

    monkeypatch.setattr("rat.tool_loop.ollama_chat_caller", lambda model, endpoint, timeout: caller)
    get_adapter("ollama", mode="plan").run("plan it", tmp_path, Budget(max_seconds=10))
    assert "read_file" in seen[0] and not any(c.name in seen[0] for c in WRITES)


def test_search_never_reads_its_pattern_as_a_git_option(tmp_path: Path) -> None:
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "a.txt").write_text("this is a.txt\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(tmp_path), "add", "a.txt"], check=True)
    pager = tmp_path / "pager.sh"  # `--open-files-in-pager=<cmd>` makes git run <cmd>
    pager.write_text(f"#!/bin/sh\ntouch {tmp_path / 'ran.txt'}\n", encoding="utf-8")
    pager.chmod(0o755)
    # without -e the pattern is an option, git looks for "a.txt" instead and opens the match in the "pager"
    execute_tool(ToolCall("search", {"pattern": f"--open-files-in-pager={pager}", "path": "a.txt"}), tmp_path)
    assert not (tmp_path / "ran.txt").exists()
    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "--one"}), tmp_path)
    assert ok and out == "(no matches)"


def test_search_stays_inside_the_workspace(tmp_path: Path) -> None:
    ws = tmp_path / "ws"
    ws.mkdir()
    (tmp_path / "top.txt").write_text("secret\n", encoding="utf-8")
    (ws / "in.txt").write_text("secret inside\n", encoding="utf-8")
    (ws / "link.txt").symlink_to(tmp_path / "top.txt")
    (ws / "ok.txt").symlink_to(ws / "in.txt")
    # no git repo here: the files are read directly
    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "secret"}), ws)
    assert ok and out.splitlines() == ["in.txt:1:secret inside", "ok.txt:1:secret inside"]

    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    subprocess.run(["git", "-C", str(tmp_path), "add", "."], check=True)
    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "secret", "path": ":(top)top.txt"}), ws)
    assert not ok and out == "error: path not found: :(top)top.txt"  # a file name, not git's "from the top of the repo"
    out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "secret", "path": "in.txt"}), ws)
    assert ok and out == "in.txt:1:secret inside"


def test_search_in_a_path_that_does_not_exist_says_so(tmp_path: Path) -> None:
    (tmp_path / "a.py").write_text("one\n")
    for path in ("nope", "*.py"):
        out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": "one", "path": path}), tmp_path)
        assert (out, ok) == (f"error: path not found: {path}", False)


@pytest.mark.parametrize("in_git", [True, False])
def test_search_takes_regexes_and_plain_text_the_same_way_in_and_outside_git(tmp_path: Path, in_git: bool) -> None:
    """The tool says "text or regex": `def (foo|bar)` and `\\d+` found nothing under git grep's basic regex, and
    outside git only plain text matched. Now both places match plain text or a Perl-style regex."""
    if in_git:
        subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "m.py").write_text("def foo():\n    return 42\nitems[0] = print(\n", encoding="utf-8")
    (tmp_path / "bin.dat").write_bytes(b"\0def foo\n")

    def hits(pattern: str) -> list[str]:
        out, ok, _, _ = execute_tool(ToolCall("search", {"pattern": pattern}), tmp_path)
        assert ok, out
        return out.splitlines()

    assert hits("def (foo|bar)") == ["m.py:1:def foo():"]
    assert hits("return \\d+") == ["m.py:2:    return 42"]
    assert hits("def foo") == ["m.py:1:def foo():"]  # plain text; binary files are skipped
    assert hits("items[0]") == ["m.py:3:items[0] = print("]  # plain text that means more as a regex
    assert hits("print(") == ["m.py:3:items[0] = print("]  # plain text that is no valid regex
    assert hits("nothing here") == ["(no matches)"]


def test_the_search_tool_describes_what_it_does() -> None:
    from rat.tool_loop import TOOL_SCHEMAS

    desc = next(t["function"]["description"] for t in TOOL_SCHEMAS if t["function"]["name"] == "search")
    assert "regex" in desc and "(foo|bar)" in desc


def _search_in_thread(workdir: Path, pattern: str, cancel_event: threading.Event | None = None):
    box: dict = {}

    def run() -> None:
        box["res"] = execute_tool(ToolCall("search", {"pattern": pattern}), workdir, cancel_event=cancel_event)

    th = threading.Thread(target=run, daemon=True)
    th.start()
    return th, box


def test_a_runaway_regex_stops_and_falls_back_to_plain_text(tmp_path: Path) -> None:
    """`(a+)+$` on one 30-character line ran over a minute in-process (35.2 s at 29), past the 10 s limit, which was
    only checked between files. Now the regex runs where it can be stopped: after a second on one line the search
    goes on as plain text and says so, and the normal files around it are still searched as regexes."""
    (tmp_path / "a.txt").write_text("ok aaa\n" + "a" * 30 + "b\n", encoding="utf-8")
    (tmp_path / "b.txt").write_text("aaaa\nliteral (a+)+$ here\n", encoding="utf-8")
    th, box = _search_in_thread(tmp_path, "(a+)+$")
    th.join(6.0)
    assert not th.is_alive(), "search still running after 6 s"
    out, ok, _, _ = box["res"]
    assert ok, out
    lines = out.splitlines()
    assert "a.txt:1:ok aaa" in lines  # matched as a regex before the slow line
    assert "b.txt:2:literal (a+)+$ here" in lines  # plain text after the fallback
    assert any("plain text" in ln for ln in lines), out


def test_esc_stops_a_running_regex_search(tmp_path: Path) -> None:
    (tmp_path / "a.txt").write_text("a" * 30 + "b\n", encoding="utf-8")
    cancel = threading.Event()
    th, box = _search_in_thread(tmp_path, "(a+)+$", cancel)
    threading.Timer(0.3, cancel.set).start()
    th.join(2.0)
    assert not th.is_alive(), "search ignored the stop"
    out, ok, _, _ = box["res"]
    assert not ok and "stopped" in out


def test_ollama_chat_caller_payload_options(monkeypatch) -> None:
    import io
    import json
    from rat.tool_loop import ollama_chat_caller

    captured: list[dict] = []

    class _FakeResp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def _fake_urlopen(req, timeout=0):
        captured.append(json.loads(req.data.decode("utf-8")))
        return _FakeResp(json.dumps({"message": {"content": "ok"}, "prompt_eval_count": 3, "eval_count": 2}).encode())

    # Since the abort() change, the caller sends through its own opener, not urllib.request.urlopen.
    monkeypatch.setattr("urllib.request.build_opener", lambda *handlers: type("Opener", (), {"open": staticmethod(_fake_urlopen)})())
    monkeypatch.delenv("RAT_OLLAMA_THINK", raising=False)
    monkeypatch.delenv("RAT_OLLAMA_NUM_CTX", raising=False)
    monkeypatch.delenv("RAT_OLLAMA_NUM_PREDICT", raising=False)

    reply = ollama_chat_caller("m")([{"role": "user", "content": "hi"}], [])
    assert reply.text == "ok" and reply.tokens == 5
    assert captured[-1]["think"] is False
    assert "options" not in captured[-1]

    monkeypatch.setenv("RAT_OLLAMA_THINK", "1")
    monkeypatch.setenv("RAT_OLLAMA_NUM_CTX", "4096")
    monkeypatch.setenv("RAT_OLLAMA_NUM_PREDICT", "512")
    ollama_chat_caller("m")([{"role": "user", "content": "hi"}], [])
    assert captured[-1]["think"] is True
    assert captured[-1]["options"] == {"num_ctx": 4096, "num_predict": 512}
