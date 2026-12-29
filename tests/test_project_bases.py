"""The Web Desk lists the projects of a person whose folder is not called "Github", and lets them add one from anywhere."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from rat.board import add_project, find_project
from rat.config import WakeupConfig
from rat.line import line
from rat.store import WorkspaceStore


def _repo(path: Path) -> Path:
    path.mkdir(parents=True)
    subprocess.run(["git", "init", "-q", str(path)], check=True)
    return path


def _names(store: WorkspaceStore, fallback: Path) -> list[str]:
    return [p["project"] for p in line(store, fallback=fallback, include_all_archived=True)["projects"]]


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
