"""Shared fixtures of the Phase 2 pointer tests: a small git repo whose store is RAT_PTR_STORE."""
from __future__ import annotations

import subprocess

from rat.ptr.objects import ObjectStore


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


def make_repo(tmp_path, monkeypatch):
    r = tmp_path / "repo"
    r.mkdir()
    git(r, "init", "-q", "-b", "main")
    git(r, "config", "user.name", "t")
    git(r, "config", "user.email", "t@t")
    (r / "a.py").write_text("v1\n")
    (r / "b.py").write_text("b1\n")
    git(r, "add", "-A")
    git(r, "commit", "-qm", "init")
    monkeypatch.setenv("RAT_PTR_STORE", str(tmp_path / "store"))
    for name in ("RAT_PTR_NS", "RAT_PTR_ASK_CLOUD", "RAT_PTR_DEREF_BUDGET", "RAT_PTR_SESSION_TTL_S"):
        monkeypatch.delenv(name, raising=False)
    return r


def open_store(tmp_path):
    s = ObjectStore(tmp_path / "store")
    yield s
    s.close()
