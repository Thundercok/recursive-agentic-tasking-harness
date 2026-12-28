"""Keep every test away from the real ~/.rat state, whose index holds a person's files, and from a real model."""
import atexit
import os
import shutil
import tempfile

import pytest

_state = tempfile.mkdtemp(prefix="rat_tests_")
atexit.register(shutil.rmtree, _state, ignore_errors=True)
os.environ.setdefault("RAT_STATE_DIR", _state)


@pytest.fixture
def agent_bins(tmp_path, monkeypatch):
    """Stub `claude`, `agy` and `ollama` on PATH, so routing tests pass on machines (CI) without the real CLIs.
    The stubs exit at once; tests that run a turn still patch the adapter."""
    bindir = tmp_path / "_bin"
    bindir.mkdir()
    for name in ("claude", "agy", "ollama"):
        stub = bindir / name
        stub.write_text("#!/bin/sh\nexit 0\n")
        stub.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ.get('PATH', '')}")
    return bindir


import pytest  # noqa: E402
import sys  # noqa: E402

FAKE_CLAUDE = """#!{py}
import sys, json, os
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); sys.exit(0)
a = sys.argv[1:]
sid = a[a.index("--session-id") + 1] if "--session-id" in a else "unsaved-123"  # claude reports an id either way
text = "ok"
if "--input-format" in a:  # live steering: the prompt, then any steer message, arrive as JSON lines on stdin
    first = json.loads(sys.stdin.readline())
    if os.environ.get("FAKE_CLAUDE_LOG"):  # one JSON line per prompt received
        with open(os.environ["FAKE_CLAUDE_LOG"], "a") as f:
            f.write(json.dumps(first["message"]["content"]) + "\\n")
    if os.environ.get("FAKE_CLAUDE_WAIT_STEER"):
        text = "steered: " + json.loads(sys.stdin.readline())["message"]["content"]
print(json.dumps({{"type": "result", "subtype": "success", "session_id": sid, "result": text,
                  "usage": {{"input_tokens": 5, "output_tokens": 3}}}}), flush=True)
"""


@pytest.fixture
def fake_claude(tmp_path, monkeypatch):
    """A `claude` script on PATH that answers "ok" at once (or "steered: <msg>" with FAKE_CLAUDE_WAIT_STEER=1, after
    one steer message); returns its path."""
    monkeypatch.setenv("RAT_CLAUDE_HELPERS", "0")
    bindir = tmp_path / "_fake_claude"
    bindir.mkdir()
    exe = bindir / "claude"
    exe.write_text(FAKE_CLAUDE.format(py=sys.executable))
    exe.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ.get('PATH', '')}")
    return str(exe)


@pytest.fixture(autouse=True)
def _no_real_global_instructions(monkeypatch, tmp_path_factory):
    """The developer's own ~/.rat/instructions.md must not leak into prompts the tests pin."""
    from rat import prompt_cache

    real = prompt_cache.load_global_instructions
    empty_home = tmp_path_factory.mktemp("nohome")
    monkeypatch.setattr(prompt_cache, "load_global_instructions", lambda home=None, max_chars=1200: real(home or empty_home, max_chars))
    import rat.turn_context as tc

    monkeypatch.setattr(tc, "load_global_instructions", prompt_cache.load_global_instructions)


@pytest.fixture(autouse=True)
def _no_real_claude_transcripts(monkeypatch, tmp_path_factory):
    """A test that opens the shell must not start reading the developer's own chats in Claude Code or Antigravity."""
    from rat import app_chats, claude_log

    empty = tmp_path_factory.mktemp("noclaude")
    monkeypatch.setattr(claude_log, "claude_home", lambda: empty)
    monkeypatch.setattr(app_chats, "antigravity_home", lambda: empty)
