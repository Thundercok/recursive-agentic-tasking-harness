"""Agent CLI versions: asked once per binary, and a CLI that hangs on --version can't freeze a turn."""
from __future__ import annotations

import os
import stat
import sys
import time
from pathlib import Path

import pytest

from rat.adapters import base
from rat.adapters.ollama import OllamaAdapter

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="shell-script CLIs")


def _fake(tmp: Path, name: str, body: str) -> Path:
    fp = tmp / name
    fp.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
    fp.chmod(fp.stat().st_mode | stat.S_IEXEC)
    return fp


def test_version_spawns_the_cli_once(tmp_path, monkeypatch):
    calls = tmp_path / "calls"
    _fake(tmp_path, "ollama", f'echo x >> "{calls}"\necho "ollama 9.9"')
    monkeypatch.setenv("PATH", f"{tmp_path}:/usr/bin:/bin")
    a = OllamaAdapter(model="m")
    assert [a.version() for _ in range(5)] == ["ollama 9.9 (m)"] * 5
    assert calls.read_text().count("x") == 1


def test_changed_binary_is_asked_again(tmp_path):
    fp = _fake(tmp_path, "cli", 'echo "v1"')
    assert base.cli_version(str(fp)) == "v1"
    time.sleep(0.02)
    fp.write_text('#!/bin/sh\necho "v2"\n', encoding="utf-8")

    st = fp.stat()
    os.utime(fp, (st.st_atime, st.st_mtime + 5))
    assert base.cli_version(str(fp)) == "v2"


def test_hung_version_gives_up(tmp_path, monkeypatch):
    fp = _fake(tmp_path, "hang", "sleep 20")
    monkeypatch.setattr(base, "VERSION_TIMEOUT_S", 1, raising=False)
    t0 = time.monotonic()
    assert base.cli_version(str(fp)) == "unknown"
    assert time.monotonic() - t0 < 4
