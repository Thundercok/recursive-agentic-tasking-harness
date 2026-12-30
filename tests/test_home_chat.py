"""Projects and every project are chats themselves (rat.home_chat): one home chat each, and the other chats inside."""
from __future__ import annotations

import time
from pathlib import Path

import pytest

from rat import app_chats, chat_index, claude_log, home_chat, subchat
from rat.board import find_project
from rat.line import line, line_with_boards
from rat.store import SessionTurn
from tests.test_chat_index import Home


@pytest.fixture
def home(tmp_path, monkeypatch) -> Home:
    monkeypatch.setattr(claude_log, "claude_home", lambda: tmp_path / "claude")
    monkeypatch.setattr(app_chats, "antigravity_home", lambda: tmp_path / "agy")
    chat_index._home.cache_clear()
    return Home(tmp_path)


def _say(home: Home, folder: Path, chat: str, reply: str = "Done.") -> None:
    home.store.ensure_chat(folder, chat, "app")
    home.store.append_turn(folder, SessionTurn.make("claude", "go", reply, "verified"), chat_id=chat)


def _line(home: Home) -> dict[str, dict]:
    got = line(home.store, include_all_archived=True)["projects"]
    names = [p["project"] for p in got]
    assert len(names) == len(set(names))
    return {p["project"]: p for p in got}


def test_a_project_without_a_word_said_has_its_home_chat(home):
    app = _line(home)["app"]
    assert (app["home"]["id"], app["home"]["title"], app["home"]["empty"]) == ("home-app", "app", True)
    assert app["jobs"] == []


def test_the_home_chat_stands_apart_from_the_chats_inside(home):
    _say(home, home.repo, "home-app", "Ready.\n<ask>\nDeploy now?\n1. Yes *\n2. No\n</ask>")
    _say(home, home.repo, "c-1")
    app = _line(home)["app"]
    assert [j["id"] for j in app["jobs"]] == ["c-1"]
    assert (app["home"]["state"], app["home"]["question"], app["home"].get("empty")) == ("needs_you", "Deploy now?", None)


def test_a_renamed_repo_keeps_its_home_chat(home):
    _say(home, home.repo, "home-old-name")
    app = _line(home)["app"]
    assert (app["home"]["id"], app["home"].get("empty"), app["jobs"]) == ("home-old-name", None, [])


def test_of_two_home_chats_the_later_one_counts_and_the_other_stays_readable(home):
    _say(home, home.repo, "home-old-name")
    time.sleep(0.01)
    _say(home, home.repo, "home-app")
    app = _line(home)["app"]
    assert app["home"]["id"] == "home-app"
    assert [j["id"] for j in app["jobs"]] == ["home-old-name"]


def test_projects_is_the_folder_that_holds_them_and_comes_last_once(home):
    assert list(_line(home))[-1] == home_chat.PROJECTS
    home.store.record_project_visit(home.github, home.sessions.state)
    _say(home, home.github, home_chat.home_id(home_chat.PROJECTS))
    _say(home, home.github, "c-2")
    got = _line(home)
    projects = got[home_chat.PROJECTS]
    assert (projects["path"], projects["chosen"]) == (str(home.github), True)
    assert (projects["home"]["title"], [j["id"] for j in projects["jobs"]]) == ("Projects", ["c-2"])
    assert find_project(home.store.load_state(), home_chat.PROJECTS, allow_archived_slugs=True, store=home.store) == home.github


def test_the_question_of_projects_comes_with_its_answers(home):
    _say(home, home.github, home_chat.home_id(home_chat.PROJECTS), "Ready.\n<ask>\nWhich one?\n1. app *\n2. None\n</ask>")
    out = line_with_boards(home.store, home.store.load_state(), home.repo, archived=True, boards=1)
    [session] = next(b for b in out["boards"] if b["project"] == home_chat.PROJECTS)["sessions"]
    assert session["needsYouOptions"] == ["app", "None"]


def test_without_a_folder_of_projects_there_is_no_projects_chat(tmp_path, home):
    alone = tmp_path / "work" / "solo"
    alone.mkdir(parents=True)
    state = home.store.load_state()
    state.last_project, state.recent_projects = str(alone), [str(alone)]
    got = line(home.store, state, include_all_archived=True)["projects"]
    assert home_chat.PROJECTS not in [p["project"] for p in got]
    assert find_project(state, home_chat.PROJECTS, store=home.store) is None


def test_a_chat_of_another_app_opened_above_the_repos_is_in_projects(home):
    home.claude_chat("s1", home.github, home.repo / "ui" / "view.py")
    got = _line(home)
    assert [j["id"] for j in got[home_chat.PROJECTS]["jobs"]] == ["claude:s1"]
    assert got["app"]["jobs"] == [] and "Other chats" not in got


def test_a_home_chat_uses_brainstorm_profile_not_tiny_subchat_cap(home):
    got = subchat.profile_for(home.store, home.repo, "home-app")
    assert (got.rotate_tokens, got.recent_window) == (subchat.brainstorm_profile().rotate_tokens, subchat.brainstorm_profile().recent_window)
    assert subchat.profile_for(home.store, home.repo, "c-1").kind == "parent"


def test_the_inbox_is_no_project_and_has_no_home_chat(home):
    inbox = home.github / "_inbox"
    inbox.mkdir()
    home.store.record_project_visit(inbox, home.sessions.state)
    _say(home, inbox, "c-1")
    assert "home" not in _line(home)["_inbox"]


def test_two_home_chats_of_the_same_second_are_told_apart_by_which_was_written_last(home):
    import os

    _say(home, home.repo, "home-old-name")
    _say(home, home.repo, "home-app")
    for cid in ("home-old-name", "home-app"):  # both turns in one second, as on a fast machine
        fp = home.store._chat_file(home.repo, cid)
        rows = fp.read_text().splitlines()
        fp.write_text("\n".join(r.replace(r[r.index('"timestamp": "') + 14:r.index('"', r.index('"timestamp": "') + 14)],
                                          "2026-12-30T12:00:00+00:00") for r in rows) + "\n")
    t = time.time_ns()
    os.utime(home.store._chat_file(home.repo, "home-old-name"), ns=(t, t))
    os.utime(home.store._chat_file(home.repo, "home-app"), ns=(t + 1_000_000, t + 1_000_000))
    app = _line(home)["app"]
    assert app["home"]["id"] == "home-app"
    os.utime(home.store._chat_file(home.repo, "home-old-name"), ns=(t + 2_000_000, t + 2_000_000))
    assert _line(home)["app"]["home"]["id"] == "home-old-name"
