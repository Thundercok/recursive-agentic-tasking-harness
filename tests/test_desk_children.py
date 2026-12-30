"""Smaller chats a web chat opens are run by a process of their own, which goes away when they are done."""
from __future__ import annotations

import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import children, desk_children, folder_lock, subchat
from rat.children import WAKE_HEAD
from rat.runtime import ExecutionManager, deliver_subchat_result
from rat.session import SessionConfig, SessionManager
from rat.store import SessionTurn
from rat.turn_spec import host_of, write_pid_file
from tests.test_desk_turn import Desk

TOP = "c-top"


@pytest.fixture
def desk(tmp_path, monkeypatch) -> Desk:
    d = Desk(tmp_path, monkeypatch)
    d.app = d.folder("app")
    d.started = []
    monkeypatch.setattr(desk_children, "_start", lambda folder: d.started.append(folder) or os.getpid())
    monkeypatch.setattr(folder_lock, "WAIT_S", 0.01)
    return d


@pytest.fixture
def gone() -> int:
    """The pid of a process that has ended."""
    p = subprocess.Popen(["true"])
    p.wait()
    return p.pid


def links(desk) -> dict:
    return subchat.load_links(desk.store, desk.app)


def runner(desk, monkeypatch, answers: dict[str, str] | None = None) -> list[tuple[str, str]]:
    """Runs the runner to its end with turns that end at once; returns what it sent."""
    em = ExecutionManager(SimpleNamespace(cfg=desk.store.cfg, store=desk.store), SessionManager(desk.store))
    sent: list[tuple[str, str]] = []

    def submit(project, chat_id, prompt, config=None, **kw):
        sent.append((chat_id, prompt))
        text = (answers or {}).get(chat_id, "ok")
        desk.store.append_turn(project, SessionTurn.make("claude", prompt, text, "verified", tokens=10), chat_id=chat_id)
        deliver_subchat_result(desk.store, project, chat_id, chat_id, SimpleNamespace(response_text=text, result=SimpleNamespace(exit_code=0)), None)

    monkeypatch.setattr(em, "submit", submit)
    desk_children.run_until_done(desk.store, em, desk.app, poll_s=0.001)
    return sent


def opens(desk, *tasks: str, by: str = TOP) -> None:
    desk.during = lambda: children.open_children(desk.store, desk.app, by, list(tasks), owner=os.getpid())


def test_what_a_web_chat_opens_is_run_and_the_chat_goes_on(desk, monkeypatch):
    opens(desk, "read the pages", "write the tests")
    desk.send(project="app", chatId=TOP, title="big job", agent="claude", model="opus", mode="build")
    assert desk.started == [desk.app]
    a, b = links(desk)[TOP] and [c for c in links(desk) if c != TOP]
    sent = runner(desk, monkeypatch, {a: "12 pages"})
    assert [c for c, _ in sent] == [a, b, TOP]
    assert sent[2][1].startswith(WAKE_HEAD) and "12 pages" in sent[2][1]
    assert not desk_children._pid_file(desk.store, desk.app).exists()
    # they work with what was picked in the web app
    assert SessionManager(desk.store).get_config(desk.app, a) == SessionConfig("claude", "opus", "build", "auto")


def test_a_chat_that_opens_nothing_starts_no_runner(desk):
    desk.send(project="app", chatId=TOP)
    assert desk.started == []


def test_a_runner_that_is_at_work_gets_the_new_ones_too(desk):
    write_pid_file(desk_children._pid_file(desk.store, desk.app), os.getppid())
    opens(desk, "one")
    desk.send(project="app", chatId=TOP)
    assert desk.started == []
    assert [link["owner"] for link in links(desk).values() if link.get("parent")] == [os.getppid()]


def test_the_runner_waits_for_a_turn_in_the_folder(desk, monkeypatch):
    opens(desk, "one")
    desk.send(project="app", chatId=TOP)
    looks = []

    def live(_):
        looks.append(1)
        return iter([SimpleNamespace(project_dir=str(desk.app), use_worktree=False)] if len(looks) < 4 else [])

    monkeypatch.setattr(folder_lock, "live_turns", live)
    sent = runner(desk, monkeypatch)
    assert len(looks) >= 4 and len(sent) == 2


def test_a_smaller_chat_that_asks_is_answered_in_the_web_app(desk, monkeypatch):
    opens(desk, "pick a name")
    desk.send(project="app", chatId=TOP)
    [kid] = [c for c in links(desk) if c != TOP]
    ask = "Which?\n<ask>\nWhich name?\n1. a *\n2. b\n</ask>"
    assert [c for c, _ in runner(desk, monkeypatch, {kid: ask})] == [kid]  # and it ends: only the user can go on
    assert links(desk)[kid]["status"] == "asks"
    desk.during = lambda: None
    desk.started.clear()
    desk.send(project="app", chatId=kid, prompt="1")
    assert desk.started == [desk.app]
    assert [c for c, _ in runner(desk, monkeypatch)] == [TOP]


def test_what_a_cut_off_turn_opened_is_not_started_later(desk, gone):
    old, = children.open_children(desk.store, desk.app, TOP, ["left behind"], owner=gone)
    alive, = children.open_children(desk.store, desk.app, TOP, ["a terminal's"], owner=os.getppid())
    desk.send(project="app", chatId=TOP)
    assert (links(desk)[old]["status"], links(desk)[alive]["status"]) == ("cancelled", "waiting")
    assert desk.started == []


def test_stop_ends_a_chat_and_all_below_it_and_wakes_nobody(desk, monkeypatch):
    opens(desk, "one", "two")
    desk.send(project="app", chatId=TOP)
    a, b = [c for c in links(desk) if c != TOP]
    with children.editing(desk.store, desk.app) as ls:
        ls[a]["status"] = "running"
    deep, = children.open_children(desk.store, desk.app, a, ["deeper"], owner=os.getpid())
    pid = desk.tmp / "a.pid"
    write_pid_file(pid)
    turn = SimpleNamespace(chat_id=a, project_dir=str(desk.app), pid_path=str(pid))
    other = SimpleNamespace(chat_id=a, project_dir=str(desk.tmp / "elsewhere"), pid_path=str(pid))
    monkeypatch.setattr(desk_children, "live_turns", lambda _: iter([turn, other]))
    killed = []
    monkeypatch.setattr(desk_children, "_signal_host", killed.append)
    assert desk_children.stop(desk.store, desk.app, TOP) == 3  # one ran, two had not started
    assert killed == [os.getpid()]
    assert {links(desk)[c]["status"] for c in (a, b, deep)} == {"cancelled"}
    assert runner(desk, monkeypatch) == []


def test_a_smaller_chat_stopped_before_its_turn_is_told_to_its_opener(desk, monkeypatch):
    opens(desk, "one", "two")
    desk.send(project="app", chatId=TOP)
    a, b = [c for c in links(desk) if c != TOP]
    assert desk_children.stop(desk.store, desk.app, b) == 1
    sent = runner(desk, monkeypatch)
    assert [c for c, _ in sent] == [a, TOP] and "1 done, 1 cancelled" in sent[1][1]


def test_the_real_process_starts_and_ends_by_itself(tmp_path, monkeypatch):
    d = Desk(tmp_path, monkeypatch)
    app = d.folder("app")
    monkeypatch.setenv("RAT_STATE_DIR", str(d.store.cfg.state_dir))
    write_pid_file(desk_children._pid_file(d.store, app), pid := desk_children._start(app))
    os.waitpid(pid, 0)
    assert host_of(str(desk_children._pid_file(d.store, app)))[0] == 0
    assert not desk_children._pid_file(d.store, app).exists()
