"""The web app's "next thing" button: which repo and chat it takes, and that a stale or unconfirmed click does nothing."""
from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

import pytest

from rat import desk_next as dn
from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore
from rat.verifier import CheckResult
from rat.worktree import diff_between, snapshot_tree

ASK = "Ready.\n<ask>\nShip it?\n1. Yes *\n2. No\n</ask>"


def _git(cwd: Path, *args: str, **env: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True,
                          env={**os.environ, **env}).stdout.strip()


class Desk:
    """Real repos with a real upstream, known to one store."""

    def __init__(self, tmp: Path) -> None:
        self.tmp = tmp
        self.store = WorkspaceStore(WakeupConfig(state_dir=tmp / "state"))
        self.state = self.store.load_state()

    def repo(self, name: str) -> Path:
        origin, folder = self.tmp / f"{name}.git", (self.tmp / name).resolve()
        _git(self.tmp, "init", "-q", "--bare", "-b", "main", str(origin))
        folder.mkdir()
        _git(folder, "init", "-q", "-b", "main")
        for key, value in (("user.name", "t"), ("user.email", "t@example.com"), ("commit.gpgsign", "false")):
            _git(folder, "config", key, value)
        (folder / "a.py").write_text("one\n")
        (folder / "hand.txt").write_text("one\n")
        _git(folder, "add", ".")
        _git(folder, "commit", "-qm", "first")
        _git(folder, "remote", "add", "origin", str(origin))
        _git(folder, "push", "-qu", "origin", "main")
        self.store.set_check_cmd(folder, "run-tests")
        self.store.record_project_visit(folder, self.state)
        return folder

    def turn(self, folder: Path, text: str, check: int, chat: str = "c") -> None:
        before = snapshot_tree(folder)
        (folder / "a.py").write_text(text)
        after = snapshot_tree(folder)
        self.store.append_turn(folder, SessionTurn.make(
            "claude", "Fix the login", "Done.", "verified", diff_between(folder, before, after), check_passed=check == 0),
            chat_id=chat)
        self.store.save_last_check(folder, CheckResult("run-tests", check, 1.0, "FAILED test_login"), after)

    def ask(self, folder: Path, chat: str) -> None:
        self.store.append_turn(folder, SessionTurn.make("claude", "go", ASK, "verified"), chat_id=chat)

    def commit(self, folder: Path, days_ago: float = 0) -> None:
        (folder / "hand.txt").write_text(f"{time.time()}\n")
        when = f"{int(time.time() - days_ago * 86400)} +0000"
        _git(folder, "commit", "-qam", "by hand", GIT_AUTHOR_DATE=when, GIT_COMMITTER_DATE=when)

    def next(self, open_repo: str = "") -> dict | None:
        return dn.as_json(self.store, dn.find_next(self.store, self.state, open_repo))

    def do(self, repo: str, key: str, **kw) -> dict:
        return dn.do_next(self.store, self.state, repo, key, **kw)


@pytest.fixture
def desk(tmp_path) -> Desk:
    return Desk(tmp_path)


def test_nothing_to_do(desk):
    desk.repo("app")
    assert desk.next("app") is None


def test_a_red_check_carries_the_prompt_that_fixes_it(desk):
    app = desk.repo("app")
    desk.turn(app, "two\n", check=1)
    got = desk.next("app")
    assert (got["kind"], got["repo"], got["chatId"]) == ("fix", "app", "c")
    assert "run-tests" in got["prompt"] and "FAILED test_login" in got["prompt"]
    assert not desk.do("app", got["key"])["ok"]  # a turn costs tokens: the app starts it, never this


def test_a_green_change_is_committed_by_name_only(desk):
    app = desk.repo("app")
    (app / "hand.txt").write_text("mine\n")
    desk.turn(app, "two\n", check=0)
    got = desk.next("app")
    assert (got["kind"], got["files"]) == ("commit", ["a.py"])
    assert desk.do("app", got["key"])["ok"]
    assert _git(app, "show", "--name-only", "--format=", "HEAD") == "a.py"
    assert _git(app, "status", "--short") == "M hand.txt"  # the user's own edit stays


def test_a_push_is_confirmed_first(desk):
    app = desk.repo("app")
    desk.commit(app)
    got = desk.next("app")
    assert (got["kind"], got["ahead"], got["command"], got["upstream"]) == ("push", 1, "git push", "origin/main")
    assert not desk.do("app", got["key"])["ok"]
    assert _git(app, "rev-list", "--count", "origin/main..HEAD") == "1"
    assert desk.do("app", got["key"], confirmed=True)["ok"]
    assert _git(app, "rev-list", "--count", "origin/main..HEAD") == "0"
    assert desk.next("app") is None


def test_commits_left_unpushed_for_days_are_not_mentioned(desk):
    desk.commit(desk.repo("app"), days_ago=4)
    assert desk.next("app") is None


def test_a_branch_that_is_behind_is_not_pushed(desk):
    app = desk.repo("app")
    other = desk.tmp / "other"
    _git(desk.tmp, "clone", "-q", str(desk.tmp / "app.git"), str(other))
    _git(other, "-c", "user.name=o", "-c", "user.email=o@example.com", "commit", "-q", "--allow-empty", "-m", "theirs")
    _git(other, "push", "-q")
    desk.commit(app)
    _git(app, "fetch", "-q")
    assert desk.next("app") is None


def test_the_chat_that_waited_longest_is_answered(desk):
    app = desk.repo("app")
    desk.ask(app, "c-old")
    time.sleep(1.1)  # turns are stamped to the second
    desk.ask(app, "c-new")
    got = desk.next("app")
    assert (got["kind"], got["chatId"]) == ("answer", "c-old")


def test_the_order_and_the_open_repo_first(desk):
    app, lib = desk.repo("app"), desk.repo("lib")
    desk.ask(app, "c-ask")
    desk.commit(lib)
    assert desk.next("app")["kind"] == "answer"  # the open repo wins over a more urgent thing elsewhere
    assert (desk.next("lib")["kind"], desk.next("")["kind"]) == ("push", "push")
    desk.turn(lib, "two\n", check=0)
    assert desk.next("lib")["kind"] == "commit"
    desk.turn(lib, "three\n", check=1)
    assert desk.next("lib")["kind"] == "fix"


def test_another_repo_is_offered_when_the_open_one_is_done(desk):
    desk.repo("app")
    desk.commit(desk.repo("lib"))
    got = desk.next("app")
    assert (got["kind"], got["repo"]) == ("push", "lib")
    refused = desk.do("app", got["key"], confirmed=True)  # it is done from its own repo, not from here
    assert refused["changed"] and not refused["ok"]


def test_a_click_on_a_button_that_is_out_of_date_does_nothing(desk):
    app = desk.repo("app")
    desk.turn(app, "two\n", check=0)
    key = desk.next("app")["key"]
    (app / "a.py").write_text("edited after the check\n")
    assert desk.do("app", key)["changed"]
    assert _git(app, "rev-list", "--count", "HEAD") == "1"


def test_a_folder_where_a_turn_runs_is_left_alone(desk, monkeypatch):
    from types import SimpleNamespace

    app = desk.repo("app")
    desk.turn(app, "two\n", check=1)
    monkeypatch.setattr(dn, "live_turns", lambda _dir: iter([SimpleNamespace(project_dir=str(app), chat_id="other")]))
    assert desk.next("app") is None


def test_a_failed_push_says_why(desk):
    app = desk.repo("app")
    desk.commit(app)
    _git(app, "config", "remote.origin.url", str(desk.tmp / "gone.git"))
    got = desk.do("app", desk.next("app")["key"], confirmed=True)
    assert not got["ok"] and got["error"].startswith("Not pushed: ")


def test_a_chat_with_a_background_diff_to_apply_is_left_alone(desk):
    from rat.session import SessionManager

    app = desk.repo("app")
    desk.turn(app, "two\n", check=0)
    assert desk.next("app")["kind"] == "commit"
    waiting = desk.tmp / "wt"
    waiting.mkdir()
    SessionManager(desk.store, desk.state).set_last_worktree(app, "c", waiting, "rat/x", "diff --git a/a.py b/a.py\n")
    assert desk.next("app") is None
