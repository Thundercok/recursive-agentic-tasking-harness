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
