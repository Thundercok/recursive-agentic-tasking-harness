"""Gemini CLI signed in with a Google account (no API key) is ready, not "needs GEMINI_API_KEY"."""
from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.probe import probe_runtimes
from rat.store import WorkspaceStore


@pytest.fixture
def gemini_on_path(tmp_path, monkeypatch):
    bindir = tmp_path / "bin"
    bindir.mkdir()
    fake = bindir / "gemini"
    fake.write_text("#!/bin/sh\necho 1.0\n")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}/usr/bin:/bin")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    for k in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "RAT_DEV_GEMINI_URL"):
        monkeypatch.delenv(k, raising=False)
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    return cfg, WorkspaceStore(cfg)


def _gemini(cfg, store):
    return next(r for r in probe_runtimes(cfg, store) if r.name == "gemini")


def test_google_login_counts_as_signed_in(gemini_on_path, tmp_path: Path):
    cfg, store = gemini_on_path
    creds = tmp_path / "home" / ".gemini" / "oauth_creds.json"
    creds.parent.mkdir(parents=True)
    creds.write_text('{"refresh_token": "x"}')
    st = _gemini(cfg, store)
    assert st.healthy and "GEMINI_API_KEY" not in st.note


def test_google_api_key_counts_too(gemini_on_path, monkeypatch):
    cfg, store = gemini_on_path
    monkeypatch.setenv("GOOGLE_API_KEY", "k")
    assert _gemini(cfg, store).healthy


def test_no_key_and_no_login_still_says_so(gemini_on_path):
    cfg, store = gemini_on_path
    st = _gemini(cfg, store)
    assert not st.healthy and "sign" in st.note.lower()
