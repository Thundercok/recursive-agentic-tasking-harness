"""Audit 2026-12-30: a "~word" that names no user's home does not crash the chat view or the Add project form, a Projects
job that leaves every project out says why, and a command over its time is stopped where there is no process group."""
from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

import pytest

from rat import across
from rat.board import add_project
from rat.config import WakeupConfig
from rat.desk_chat import made_files
from rat.store import SessionTurn, WorkspaceStore


def test_an_answer_with_an_unknown_users_tilde_lists_no_file(tmp_path: Path):
    turn = SessionTurn.make("claude", "pin it", "Pinned it as `pydantic~=2.5` and ~nosuchuser_x/a.txt.", "verified")
    assert made_files([turn], tmp_path) == []


def test_adding_a_path_of_an_unknown_users_home_is_a_plain_refusal(tmp_path: Path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    with pytest.raises(ValueError):
        add_project(store, "~nosuchuser_x/code")


def _repo(path: Path) -> Path:
    path.mkdir(parents=True)
    run = lambda *a: subprocess.run(["git", "-C", str(path), *a], check=True, capture_output=True)
    run("init", "-q", "-b", "main")
    (path / "f.txt").write_text("x")
    run("add", ".")
    run("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "i")
    (path / "f.txt").write_text("uncommitted")
    return path


def test_a_job_that_leaves_out_every_project_says_why(tmp_path: Path):
    base = tmp_path / "Github"
    for name in ("alpha", "beta"):
        _repo(base / name)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    opened, left = across.open_in_projects(store, base, "chat1", ["*=do a thing"], 0)
    assert opened == [] and set(left) == {"alpha", "beta"}


def test_a_command_over_its_time_is_stopped_without_a_process_group(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(across, "COMMAND_S", 0.5)
    monkeypatch.delattr(os, "killpg")
    t0 = time.monotonic()
    assert "longer than" in across._changes(tmp_path, "sleep 30")
    assert time.monotonic() - t0 < 10
