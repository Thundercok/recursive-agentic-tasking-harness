"""`rat status` answers without rat.engine (which imports every adapter), and says exactly what the engine would."""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def fake_path(tmp_path: Path) -> str:
    bindir = tmp_path / "bin"
    bindir.mkdir()
    for name in ("claude", "ollama", "agy"):
        exe = bindir / name
        exe.write_text("#!/bin/sh\necho 1.0\n")
        exe.chmod(0o755)
    return f"{bindir}{os.pathsep}/usr/bin{os.pathsep}/bin"


@pytest.mark.skipif(sys.platform == "win32", reason="fake CLIs are POSIX scripts")
def test_status_does_not_import_the_engine(tmp_path, fake_path):
    code = ("import sys\nfrom rat.cli import main\nrc = main(['status'])\n"
            "print('ENGINE' if 'rat.engine' in sys.modules else 'NO ENGINE', rc)")
    env = {**os.environ, "PYTHONPATH": str(ROOT), "RAT_STATE_DIR": str(tmp_path / "st"), "PATH": fake_path}
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, cwd=tmp_path, timeout=60)
    assert out.stdout.strip().splitlines()[-1] == "NO ENGINE 0", out.stdout + out.stderr


@pytest.mark.skipif(sys.platform == "win32", reason="fake CLIs are POSIX scripts")
@pytest.mark.parametrize("with_clis", [True, False])
def test_status_prints_what_the_engine_would(tmp_path, fake_path, monkeypatch, capsys, with_clis):
    from rat import cli
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine

    monkeypatch.setenv("PATH", fake_path if with_clis else f"/usr/bin{os.pathsep}/bin")
    cfg = WakeupConfig(state_dir=tmp_path / "st")
    assert cli.cmd_status(WakeupEngine(cfg)) == 0
    by_engine = capsys.readouterr().out
    assert cli.cmd_status(cli._engine_for("status", cfg)) == 0
    assert capsys.readouterr().out == by_engine
    assert ("route ▸ none" in by_engine) != with_clis
