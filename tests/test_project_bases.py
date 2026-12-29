"""The Web Desk lists the projects of a person whose folder is not called "Github", and lets them add one from anywhere."""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from rat.board import add_project, find_project
from rat.config import WakeupConfig
from rat.home_chat import PROJECTS
from rat.line import line
from rat.store import SessionTurn, WorkspaceStore


def _repo(path: Path) -> Path:
    path.mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(path)], check=True)
    return path


def _names(store: WorkspaceStore, fallback: Path) -> list[str]:
    return [p["project"] for p in line(store, fallback=fallback, include_all_archived=True)["projects"] if p["project"] != PROJECTS]


def test_the_folders_the_user_set_are_listed_and_only_those(tmp_path):
    rat = _repo(tmp_path / "Github" / "rat")
    _repo(tmp_path / "Github" / "other")
    app = _repo(tmp_path / "work" / "app")
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state", project_roots=(tmp_path / "work", tmp_path / "gone")))
    assert _names(store, rat) == ["app"]
    assert find_project(store.load_state(), "app", rat, allow_archived_slugs=True, store=store) == app.resolve()


def test_without_a_setting_the_projects_beside_rat_are_listed(tmp_path):
    rat, app = _repo(tmp_path / "code" / "rat"), _repo(tmp_path / "code" / "app")
    (tmp_path / "code" / "notes").mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    assert set(_names(store, rat)) == {"rat", "app"}
    assert find_project(store.load_state(), "app", rat, allow_archived_slugs=True, store=store) == app.resolve()


def test_a_home_folder_is_never_listed_whole(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    rat = _repo(tmp_path / "rat")
    _repo(tmp_path / "dotfiles")
    assert _names(WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state")), rat) == ["rat"]


def test_a_project_can_be_added_from_anywhere(tmp_path):
    rat, far = _repo(tmp_path / "code" / "rat"), _repo(tmp_path / "elsewhere" / "far")
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    assert add_project(store, f"  '{far}/src/..'  ".replace("/src/..", "")) == "far"
    assert "far" in _names(store, rat)
    assert find_project(store.load_state(), "far", rat, allow_archived_slugs=True, store=store) == far.resolve()


@pytest.mark.parametrize("bad", ["", "   ", "/no/such/folder", "relative/path"])
def test_a_folder_that_is_not_there_is_refused_in_plain_words(tmp_path, bad):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    with pytest.raises(ValueError):
        add_project(store, bad)
    assert not store.load_state().recent_projects


def test_the_home_folder_itself_is_not_a_project(tmp_path):
    with pytest.raises(ValueError):
        add_project(WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state")), str(Path.home()))


def test_a_project_is_the_users_once_they_picked_it_or_worked_in_it(tmp_path):
    rat, app, idle = (_repo(tmp_path / "code" / n) for n in ("rat", "app", "idle"))
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))

    def chosen() -> set[str]:
        got = {p["project"] for p in line(store, fallback=rat, include_all_archived=True)["projects"] if p["chosen"]}
        assert (PROJECTS in got) == bool(got)  # the chat over them all comes with the first project
        return got - {PROJECTS}

    assert chosen() == set()  # RAT itself is only a folder that was found, too
    add_project(store, str(app))
    assert chosen() == {"app"}
    store.append_turn(idle, SessionTurn.make("claude", "go", "Done.", "verified"), chat_id="c-1")
    assert chosen() == {"app", "idle"}


def test_a_found_project_says_where_it_is_and_when_it_was_last_worked_on(tmp_path):
    rat, app = _repo(tmp_path / "code" / "rat"), _repo(tmp_path / "code" / "app")
    os.utime(app / ".git" / "HEAD", (1_000_000, 1_000_000))
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    found = {p["project"]: p for p in line(store, fallback=rat, include_all_archived=True)["projects"]}
    assert found["app"]["path"] == str(app.resolve())
    assert found["rat"]["touched"] > found["app"]["touched"] == 1_000_000
