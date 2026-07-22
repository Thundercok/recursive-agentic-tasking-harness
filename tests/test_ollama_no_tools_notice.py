"""OllamaAdapter prepends a no-tools honesty notice on both streaming and non-streaming runs."""
from __future__ import annotations

import stat
import sys
from pathlib import Path

from rat.adapters.base import Budget
from rat.adapters.ollama import NO_TOOLS_NOTICE, OllamaAdapter


def _fake_ollama(tmp_path: Path) -> str:
    exe = tmp_path / "fake_ollama.py"
    exe.write_text(f"#!{sys.executable}\nimport sys\nsys.stdout.write(sys.stdin.read())\n", encoding="utf-8")
    exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
    return str(exe)


def test_ollama_prepends_no_tools_notice_non_streaming(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "0")
    exe = _fake_ollama(tmp_path)
    res = OllamaAdapter(binary=exe, model="m").run("hello world", tmp_path, Budget(max_seconds=10))
    assert res.exit_code == 0
    assert res.stdout.startswith(NO_TOOLS_NOTICE)
    assert res.stdout.endswith("hello world")


def test_ollama_prepends_no_tools_notice_streaming(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_OLLAMA_TOOLS", "0")
    exe = _fake_ollama(tmp_path)
    chunks: list[str] = []
    res = OllamaAdapter(binary=exe, model="m").run(
        "hello world", tmp_path, Budget(max_seconds=10), on_delta=chunks.append
    )
    assert res.exit_code == 0
    assert res.stdout.startswith(NO_TOOLS_NOTICE)
    assert res.stdout.endswith("hello world")
    assert "".join(chunks) == res.stdout


def test_ollama_full_path_uses_tools_by_default(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("RAT_OLLAMA_TOOLS", raising=False)
    adapter = OllamaAdapter(binary="/usr/local/bin/ollama", model="m")
    called = []
    monkeypatch.setattr(adapter, "_run_with_tools", lambda *a, **kw: called.append(a[0]) or "tools-ok")
    assert adapter.run("hello", tmp_path, Budget(max_seconds=10)) == "tools-ok"
    assert called == ["hello"]
