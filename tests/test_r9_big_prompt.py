"""A prompt over 128 KiB (big @file attachments): ollama gets it on stdin and answers, and lanes that take the prompt
as an argument refuse it with what to do instead of crashing with 'Argument list too long'."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from rat.adapters import AgyAdapter, ClaudeCodeAdapter, OllamaAdapter
from rat.adapters.base import Budget
from rat.adapters.ollama import NO_TOOLS_NOTICE


def _fake(tmp_path: Path, name: str, body: str) -> str:
    exe = tmp_path / name
    exe.write_text(f"#!{sys.executable}\nimport sys\nif '--version' in sys.argv:\n    print('fake 1.0'); sys.exit(0)\n{body}")
    exe.chmod(0o755)
    return str(exe)


@pytest.mark.parametrize("streaming", [True, False])
def test_ollama_takes_a_big_prompt_on_stdin(tmp_path: Path, streaming: bool, monkeypatch):
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "0")  # the `ollama run` CLI path; a binary named ollama defaults to /api/chat
    exe = _fake(tmp_path, "ollama", "data = sys.stdin.read()\nprint(f'got {len(data)} chars, args {sys.argv[1:]}')\n")
    hooks = {"on_delta": lambda _d: None} if streaming else {}
    res = OllamaAdapter(binary=exe, model="m").run("x" * 300_000, tmp_path, Budget(max_seconds=20), **hooks)
    assert res.exit_code == 0
    expected_len = 300_000 + len(NO_TOOLS_NOTICE) + 2
    assert f"got {expected_len} chars, args ['run', 'm']" in res.response_text


@pytest.mark.parametrize("cls", [ClaudeCodeAdapter, AgyAdapter])
def test_argv_lanes_refuse_with_reason(tmp_path: Path, cls):
    exe = _fake(tmp_path, "cli", "print('{}')\n")
    with pytest.raises(RuntimeError, match=r"KB.*@file"):
        cls(binary=exe).run("x" * 300_000, tmp_path, Budget(max_seconds=20))
