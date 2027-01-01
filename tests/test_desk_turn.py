"""A turn from the web app runs in its chat's own folder, with the chat's own settings, one at a time per folder."""
from __future__ import annotations

import subprocess
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import desk_turn as dt
from rat import folder_lock
from rat.config import WakeupConfig
from rat.order import parse_order
from rat.session import SessionConfig, SessionManager
from rat.store import SessionTurn, WorkspaceStore

ASK = "Ready.\n<ask>\nDeploy now?\n1. Yes, deploy *\n2. No\n</ask>"


class Desk:
    def __init__(self, tmp: Path, monkeypatch) -> None:
        self.tmp = tmp.resolve()
        self.store = WorkspaceStore(WakeupConfig(state_dir=tmp / "state"))
        self.ran: list = []
        self.events: list[tuple[str, dict]] = []
        self.result = SimpleNamespace(worktree_path=None, worktree_branch="", response_text="done",
                                      result=SimpleNamespace(diff="", exit_code=0))
        self.during = lambda: None

        class App:
            def __init__(app, engine) -> None:
                pass

            def execute(app, request, on_event):
                self.ran.append(request)
                self.during()
                return SimpleNamespace(native_result=self.result, payload={"outcome": {"response": "done"}})

        monkeypatch.setattr(dt, "RatApplication", App)

    def folder(self, name: str) -> Path:
        p = self.tmp / name
        p.mkdir(parents=True)
        self.store.record_project_visit(p, self.store.load_state())
        return p

    def chat(self, folder: Path, chat: str, reply: str = "Done.") -> None:
        self.store.append_turn(folder, SessionTurn.make("claude", "go", reply, "verified"), chat_id=chat)

    def send(self, **request) -> dict:
        return dt.run_turn(self.store, None, {"prompt": "go on", **request}, lambda kind, data: self.events.append((kind, data)))


@pytest.fixture
def desk(tmp_path, monkeypatch) -> Desk:
    return Desk(tmp_path, monkeypatch)


@pytest.fixture
def repo(desk, monkeypatch) -> tuple[Path, Path]:
    """A repo and one of its worktrees."""
    main, tree = desk.folder("app"), desk.folder("app-tree")
    root = {main: main, tree: main}
    monkeypatch.setattr(dt, "repo_member_dirs", lambda p, state: (root.get(p, p), [main, tree] if p in root else [p]))
    return main, tree


def test_a_chat_is_answered_in_the_worktree_it_works_in(desk, repo):
    main, tree = repo
    desk.chat(tree, "c-1", ASK)
    out = desk.send(project="app", chatId="c-1", prompt="1")
    assert (desk.ran[0].workdir, desk.ran[0].chat_id) == (tree, "c-1")
    assert desk.ran[0].prompt == "Yes, deploy"  # what the terminal's key 1 sends
    assert out["workdir"] == str(tree)
    assert not desk.store._chat_file(main, "c-1").exists()  # no empty twin in the main folder


def test_never_in_another_repo(desk):
    desk.folder("app")
    other = desk.folder("other")
    desk.chat(other, "c-1")
    desk.send(project="other", chatId="c-1")
    assert desk.ran[0].workdir == other
    with pytest.raises(ValueError, match="nowhere"):
        desk.send(project="nowhere", chatId="c-1")
    assert len(desk.ran) == 1


def test_when_two_folders_have_the_chat_the_last_used_one_is_meant(desk, repo):
    main, tree = repo
    desk.chat(tree, "default")
    time.sleep(0.02)
    desk.chat(main, "default")
    desk.send(project="app", chatId="default")
    assert desk.ran[0].workdir == main


def test_a_new_step_runs_where_the_step_before_it_works(desk, repo):
    main, tree = repo
    desk.chat(tree, "c-before")
    desk.chat(main, "c-main")
    desk.send(project="app", chatId="c-new", beside=["c-before"], title="Next")
    desk.send(project="app", chatId="c-alone")
    desk.send(project="app", chatId="c-merge", beside=["c-before", "c-main"])
    assert [r.workdir for r in desk.ran] == [tree, main, main]


def test_zero_sends_the_go_on_order(desk):
    app = desk.folder("app")
    desk.chat(app, "c-1", "Tests pass.\n<ask>\nShall I continue with the next step?\n1. Yes, continue *\n2. Stop\n</ask>")
    desk.send(project="app", chatId="c-1", prompt="0")
    assert parse_order(desk.ran[0].prompt) is not None


def test_a_number_that_is_no_option_is_sent_as_it_is(desk):
    app = desk.folder("app")
    desk.chat(app, "c-1")
    desk.send(project="app", chatId="c-1", prompt="2")
    desk.send(project="app", chatId="c-1", prompt="use 2 workers")
    assert [r.prompt for r in desk.ran] == ["2", "use 2 workers"]


def test_the_chats_own_settings_are_kept_and_the_docks_win(desk):
    app = desk.folder("app")
    desk.chat(app, "c-1")
    SessionManager(desk.store).set_config(app, "c-1", SessionConfig("claude", "opus", "plan", "high"))
    desk.send(project="app", chatId="c-1")
    desk.send(project="app", chatId="c-1", agent="ollama", model="qwen", mode="build", effort="low")
    kept, picked = desk.ran
    assert (kept.pinned_agent, kept.model, kept.mode, kept.effort) == ("claude", "opus", "plan", "high")
    assert (picked.pinned_agent, picked.model, picked.mode, picked.effort) == ("ollama", "qwen", "build", "low")


def test_two_turns_in_one_folder_run_one_after_the_other(desk, monkeypatch):
    monkeypatch.setattr(folder_lock, "WAIT_S", 0.02)
    desk.folder("app")
    inside = threading.Semaphore(1)
    clash = []

    def work() -> None:
        if not inside.acquire(blocking=False):
            clash.append(1)
            return
        time.sleep(0.15)
        inside.release()

    desk.during = work
    both = [threading.Thread(target=desk.send, kwargs={"project": "app", "chatId": f"c-{i}"}) for i in range(2)]
    for t in both:
        t.start()
    for t in both:
        t.join(10)
    assert len(desk.ran) == 2 and not clash
    assert [k for k, _ in desk.events].count("queued") == 1


def _threads_seen(desk, monkeypatch, *chats: str) -> list[tuple[str, str | None]]:
    """Send one message per chat, the later ones while the first turn runs; each turn stores a thread of its own (t-1,
    t-2, ...). What each was run with, in the order they ran: (chat, the thread it goes on in)."""
    monkeypatch.setattr(folder_lock, "WAIT_S", 0.01)
    app = desk.folder("app")
    seen, inside = [], threading.Event()

    def work() -> None:
        request = desk.ran[-1]
        seen.append((request.chat_id, desk.store.get_conversation_id(app, "claude", request.state, request.chat_id)))
        inside.set()
        end = time.time() + 10
        while [k for k, _ in desk.events].count("queued") < len(chats) - 1 and time.time() < end:
            time.sleep(0.01)
        own = WorkspaceStore(desk.store.cfg)
        own.set_conversation_id(app, "claude", f"t-{len(seen)}", own.load_state(), request.chat_id)

    def send(chat: str) -> None:  # every message of the web app is a process with a store of its own
        dt.run_turn(WorkspaceStore(desk.store.cfg), None, {"prompt": "go on", "project": "app", "chatId": chat, "agent": "claude"},
                    lambda kind, data: desk.events.append((kind, data)))

    desk.during = work
    sent = [threading.Thread(target=send, args=(c,)) for c in chats]
    sent[0].start()
    assert inside.wait(10)
    for t in sent[1:]:
        t.start()
    for t in sent:
        t.join(20)
    return seen


def test_a_waiting_message_goes_on_in_the_thread_of_the_turn_before(desk, monkeypatch):
    assert _threads_seen(desk, monkeypatch, "c-1", "c-1") == [("c-1", None), ("c-1", "t-1")]


def test_the_second_waiting_message_goes_on_in_the_thread_of_the_first(desk, monkeypatch):
    assert _threads_seen(desk, monkeypatch, "c-1", "c-1", "c-1") == [("c-1", None), ("c-1", "t-1"), ("c-1", "t-2")]


def test_a_waiting_message_of_another_chat_gets_no_thread_of_this_one(desk, monkeypatch):
    assert _threads_seen(desk, monkeypatch, "c-1", "c-2") == [("c-1", None), ("c-2", None)]


def test_a_terminal_turn_in_the_folder_is_waited_for(desk, monkeypatch):
    monkeypatch.setattr(folder_lock, "WAIT_S", 0.01)
    app = desk.folder("app")
    looks = []

    def live(_dir):
        looks.append(1)
        return iter([SimpleNamespace(project_dir=str(app), use_worktree=False)] if len(looks) < 3 else [])

    monkeypatch.setattr(folder_lock, "live_turns", live)
    desk.send(project="app", chatId="c-1")
    assert len(looks) == 3 and ("queued", {"workdir": str(app)}) in desk.events


def test_a_race_lane_works_in_a_copy_that_waits_for_apply(desk):
    app = desk.folder("app")
    copy = desk.tmp / "copy"
    copy.mkdir()
    desk.result = SimpleNamespace(worktree_path=copy, worktree_branch="rat/x", response_text="done",
                                  result=SimpleNamespace(diff="diff --git a/a b/a\n", exit_code=0))
    desk.send(project="app", chatId="c-1", worktree=True)
    assert desk.ran[0].use_worktree
    assert SessionManager(desk.store).get_last_worktree(app, "c-1")[0] == copy


def test_a_message_to_projects_runs_in_the_folder_that_holds_them(desk):
    app = desk.folder("Github/app")
    subprocess.run(["git", "init", "-q", str(app)], check=True)
    out = desk.send(project="Github", chatId="home-Github", title="Projects", prompt="rename app")
    assert (out["chatId"], out["workdir"]) == ("home-Github", str(desk.tmp / "Github"))
    assert [c.title for c in desk.store.list_chats(desk.tmp / "Github")] == ["Projects"]


def test_a_turn_that_ran_is_not_reported_as_failed_when_handing_on_its_smaller_chats_breaks(desk, monkeypatch):
    folder = desk.folder("app")
    desk.chat(folder, "c1")

    def boom(*a, **k):
        raise OSError("links file locked")

    monkeypatch.setattr(dt.desk_children, "hand_over", boom)
    out = desk.send(project="app", chatId="c1")
    assert out["ok"] is True


def test_a_chat_id_with_a_path_in_it_copies_nothing_from_outside_the_old_sessions(desk, monkeypatch, tmp_path):
    folder = desk.folder("app")
    stray = tmp_path / "x.jsonl"
    stray.write_text('{"agent": "claude"}\n')
    old = tmp_path / "state" / "sessions" / "old" / "dir"
    old.mkdir(parents=True)
    monkeypatch.setattr(dt, "extra_session_dirs_for_repo", lambda *a: [old])
    got = dt.place(desk.store, desk.store.load_state(), "app", "../../../../x")
    assert got == folder
    assert not desk.store._chat_file(folder, "../../../../x").exists()


def test_stopping_a_chat_of_a_project_rat_does_not_know_says_so(tmp_path, monkeypatch, capsys):
    import io
    import json

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"project": "nope", "chatId": "x"})))
    dt.main_stop()
    out = json.loads(capsys.readouterr().out.strip())
    assert out["ok"] is False and "nope" in out["error"]


def test_web_turn_is_visible_while_running_and_removed_on_finish(desk, monkeypatch):
    from rat.turn_spec import live_turns
    # The test only verifies turn registration, not platform process inspection.
    monkeypatch.setattr("rat.lifeline.start_token", lambda _: "test-process")

    app = desk.folder("app")
    turns_dir = desk.store.cfg.state_dir / "turns"
    def during():
        turns = list(live_turns(turns_dir))
        assert any(t.chat_id == "c-live" and t.project_dir == str(app) and t.config["agent"] == "codex" for t in turns)
    desk.during = during
    desk.send(project="app", chatId="c-live", agent="codex")
    assert not list(live_turns(turns_dir))


def test_explicit_auto_does_not_keep_old_pinned_agent(desk):
    app = desk.folder("app")
    SessionManager(desk.store).set_config(app, "c-1", SessionConfig("claude", "opus", "build", "high"))
    desk.send(project="app", chatId="c-1", agent="auto")
    assert desk.ran[-1].pinned_agent is None
    assert desk.ran[-1].model is None
