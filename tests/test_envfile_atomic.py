"""A failed .env write leaves the old file whole."""
from __future__ import annotations

import io
import os
import stat
import sys

import pytest

from rat import envfile


class _FullDisk(io.TextIOWrapper):
    def write(self, s):  # noqa: D401
        super().write(s[:5])
        raise OSError(28, "No space left on device")


def test_failed_write_keeps_existing_keys(tmp_path, monkeypatch):
    fp = tmp_path / ".env"
    fp.write_text("OPENAI_API_KEY=sk-keep\nOTHER=1\n", encoding="utf-8")
    real_fdopen = os.fdopen

    def fdopen(fd, *a, **k):
        return _FullDisk(real_fdopen(fd, "wb"), encoding="utf-8")

    monkeypatch.setattr(envfile.os, "fdopen", fdopen)
    with pytest.raises(OSError):
        envfile.set_key(tmp_path, "NEW", "x")
    monkeypatch.undo()
    assert envfile.read(tmp_path) == {"OPENAI_API_KEY": "sk-keep", "OTHER": "1"}
    assert [p.name for p in tmp_path.iterdir()] == [".env"]


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX modes")
def test_written_file_is_private(tmp_path):
    envfile.set_key(tmp_path, "K", "v")
    assert stat.S_IMODE((tmp_path / ".env").stat().st_mode) == 0o600


@pytest.mark.skipif(sys.platform == "win32", reason="symlinks")
def test_symlinked_env_keeps_its_link(tmp_path):
    shared = tmp_path / "shared.env"
    shared.write_text("A=1\n", encoding="utf-8")
    proj = tmp_path / "proj"
    proj.mkdir()
    (proj / ".env").symlink_to(shared)
    envfile.set_key(proj, "B", "2")
    assert (proj / ".env").is_symlink()
    assert envfile.parse(shared.read_text(encoding="utf-8")) == {"A": "1", "B": "2"}
