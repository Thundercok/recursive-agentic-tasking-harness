"""Enter on an empty prompt does the one next thing: the choice, what it is read from, and what the shell then does."""
from __future__ import annotations

import asyncio
import re
import subprocess
import time
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from prompt_toolkit.application import create_app_session
from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.output import DummyOutput

from rat import next_action as na, shell
from rat.ask import Ask
from rat.config import WakeupConfig
from rat.next_action import NextAction, State, Waiting, next_action, read_state
from rat.session import SessionConfig, SessionManager, session_key
from rat.store import SessionTurn, WorkspaceStore
from rat.ui import prompter as prompter_mod
from rat.ui.prompter import TerminalPrompter, fit_placeholder, prompt_label
from rat.ui.theme import _vis_len
from rat.verifier import CheckResult
from rat.worktree import BranchState, diff_between, snapshot_tree

_ANSI = re.compile(r"\x1b\[[0-9;]*m")
AHEAD = BranchState("main", "origin/main", 2, 0, dirty=False)
DIRTY = BranchState("main", "origin/main", 2, 0, dirty=True)
ASKS = Waiting("/p", "c-9", "login fix", "asks")


# ── the choice ──────────────────────────────────────────────────────────────

def _text(state: State) -> str | None:
    got = next_action(state)
    return got.text if got else None


def test_a_red_check_comes_first():
    assert _text(State("red", ("a.py",), DIRTY, ASKS)) == "⏎ fix the red check"


def test_green_changes_of_this_chat_are_committed():
    assert _text(State("green", ("a.py", "b.py"), DIRTY, ASKS)) == "⏎ commit 2 files · check green"
    assert _text(State("green", ("a.py",), DIRTY)) == "⏎ commit 1 file · check green"


def test_changes_that_no_check_saw_are_not_offered():
    assert _text(State("", ("a.py",), DIRTY)) is None


def test_a_branch_that_is_only_ahead_is_pushed():
    assert _text(State("green", (), AHEAD, ASKS)) == "⏎ push 2 commits to origin/main"
    assert _text(State("", (), BranchState("main", "origin/main", 1, 0, False))) == "⏎ push 1 commit to origin/main"


@pytest.mark.parametrize("branch", [
    None,
    DIRTY,
    BranchState("main", "origin/main", 0, 0, False),
    BranchState("main", "origin/main", 2, 1, False),
    BranchState("main", "", 0, 0, False),
    BranchState("feature", "origin/main", 2, 0, False),  # a plain `git push` refuses this one
])
def test_nothing_is_pushed_otherwise(branch):
    assert _text(State("green", (), branch)) is None


@pytest.mark.parametrize("kind, says", [
    ("asks", "it asks you something"), ("blocked", "it needs your OK"), ("failed", "it failed"),
    ("check", "its check is red"),
])
def test_another_chat_that_needs_you_is_next(kind, says):
    got = next_action(State(waiting=Waiting("/p", "c-9", "login fix", kind)))
    assert got.text == f'⏎ go to "login fix" · {says}'
    assert (got.kind, got.project, got.chat_id) == ("jump", "/p", "c-9")


def test_nothing_to_do_offers_nothing():
    assert next_action(State()) is None


def test_every_line_fits_80_columns():
    label = prompt_label("t" * 40, "auto", "high", key="k")
    long = Waiting("/p", "c", "a very long chat title that goes on and on", "asks")
    for state in (State("red"), State("green", ("a",) * 120), State(branch=AHEAD), State(waiting=long)):
        assert _vis_len(label) + _vis_len(fit_placeholder(next_action(state).text, label, 80)) <= 79
    assert _vis_len(next_action(State(waiting=long)).text) <= 60  # so a normal prompt still shows why


# ── what it is read from ────────────────────────────────────────────────────

def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


class Repo:
    """A real repo with an upstream, a real store, and turns recorded the way RAT records them."""

    def __init__(self, tmp: Path) -> None:
        origin = tmp / "origin.git"
        _git(tmp, "init", "-q", "--bare", "-b", "main", str(origin))
        self.dir = (tmp / "proj").resolve()
        self.dir.mkdir()
        _git(self.dir, "init", "-q", "-b", "main")
        for key, value in (("user.name", "t"), ("user.email", "t@example.com"), ("commit.gpgsign", "false")):
            _git(self.dir, "config", key, value)
        for name in ("a.py", "b.py", "mine.txt"):
            (self.dir / name).write_text("one\n")
        _git(self.dir, "add", ".")
        _git(self.dir, "commit", "-qm", "first")
        _git(self.dir, "remote", "add", "origin", str(origin))
        _git(self.dir, "push", "-qu", "origin", "main")
        self.store = WorkspaceStore(WakeupConfig(state_dir=tmp / "state"))
        self.store.set_check_cmd(self.dir, "run-tests")
        self.sessions = SessionManager(self.store)

    def turn(self, edits: dict[str, str | None], check: int | None = 0, chat: str = "c", prompt: str = "Fix the login") -> None:
        """One turn of `chat` that writes `edits` (None deletes), then the project check with exit code `check`."""
        before = snapshot_tree(self.dir)
        self.write(edits)
        after = snapshot_tree(self.dir)
        self.store.append_turn(self.dir, SessionTurn.make(
            "claude", prompt, "Done.", "verified", diff_between(self.dir, before, after),
            check_passed=None if check is None else check == 0), chat_id=chat)
        if check is not None:
            self.check(check)

    def write(self, edits: dict[str, str | None]) -> None:
        for name, text in edits.items():
            if text is None:
                (self.dir / name).unlink()
            else:
                (self.dir / name).parent.mkdir(parents=True, exist_ok=True)
                (self.dir / name).write_text(text)

    def check(self, code: int) -> None:
        self.store.save_last_check(self.dir, CheckResult("run-tests", code, 1.0, "FAILED test_login"), snapshot_tree(self.dir))

    def state(self, chat: str = "c", busy=lambda skey: False) -> State:
        return read_state(self.store, self.sessions, self.dir, chat, busy)

    def commit(self, chat: str = "c") -> tuple[bool, str]:
        return na.commit_files(self.dir, self.state(chat).files, na.commit_message(self.store.load_turns(self.dir, chat), "title"))


@pytest.fixture
def repo(tmp_path) -> Repo:
    return Repo(tmp_path)


def test_a_quiet_repo_has_nothing_to_do(repo):
    assert next_action(repo.state()) is None


def test_the_check_is_red_after_the_last_turn(repo):
    repo.turn({"a.py": "two\n"}, check=1)
    assert repo.state().check == "red"
    repo.turn({}, check=None, prompt="why?")  # a question changes nothing
    assert repo.state().check == "red"
    assert next_action(repo.state()).kind == "fix"


def test_the_fix_prompt_carries_the_check_and_its_output(repo):
    from rat.flow import wants_check_repaired

    repo.turn({"a.py": "two\n"}, check=1)
    text = na.fix_prompt(repo.store, repo.dir)
    assert "run-tests" in text and "FAILED test_login" in text
    assert wants_check_repaired(text)  # else a check that was red before the turn is not counted


def test_an_edit_after_the_red_check_makes_it_unknown(repo):
    repo.turn({"a.py": "two\n"}, check=1)
    repo.write({"a.py": "three\n"})
    assert repo.state().check == ""


def test_a_red_check_that_another_chat_left_is_not_this_chats(repo):
    repo.turn({"a.py": "two\n"}, check=1, chat="other")
    assert next_action(repo.state()) is None


def test_a_green_rerun_by_hand_counts(repo):
    repo.turn({"a.py": "two\n"}, check=1)
    repo.check(0)
    assert next_action(repo.state()).text == "⏎ commit 1 file · check green"


def test_only_this_chats_files_are_offered(repo):
    repo.write({"mine.txt": "by hand\n"})
    repo.turn({"b.py": "other\n"}, chat="other")
    repo.turn({"a.py": "two\n", "new.py": "x\n"})
    assert repo.state().files == ("a.py", "new.py")
    assert repo.state("other").files == ("b.py",)


def test_a_file_changed_over_two_turns_is_still_this_chats(repo):
    repo.turn({"a.py": "two\n"})
    repo.turn({"a.py": "three\n"})
    assert repo.state().files == ("a.py",)


@pytest.mark.parametrize("hand_first", [True, False])
def test_a_file_that_someone_else_changed_too_stops_the_offer(repo, hand_first):
    if hand_first:
        repo.write({"a.py": "by hand\n"})
        repo.turn({"a.py": "two\n", "b.py": "two\n"})
    else:
        repo.turn({"a.py": "two\n", "b.py": "two\n"})
        repo.write({"a.py": "by hand\n"})
        repo.check(0)
    assert repo.state().files == ()


def test_work_the_chat_committed_is_not_offered_again(repo):
    repo.turn({"a.py": "two\n"})
    _git(repo.dir, "commit", "-qam", "done")
    repo.write({"a.py": "by hand\n"})
    repo.turn({"b.py": "two\n"})
    assert repo.state().files == ("b.py",)


def test_a_file_the_chat_renamed_stops_the_offer(repo):
    """The stored diff does not say what is in it, and a commit without it would be half of the change."""
    repo.write({"long.py": "line\n" * 50})
    _git(repo.dir, "add", "long.py")
    _git(repo.dir, "commit", "-qm", "long")
    repo.turn({"long.py": None, "moved.py": "line\n" * 50, "a.py": "two\n"})
    assert repo.state().check == "green" and repo.state().files == ()


def test_a_cut_diff_that_may_not_name_every_file_stops_the_offer(repo):
    repo.turn({"a.py": "two\n", "b.py": "two\n"})
    [turn] = repo.store.load_turns(repo.dir, "c")
    tree = snapshot_tree(repo.dir)
    assert na.chat_files(repo.dir, [turn], tree) == ("a.py", "b.py")
    only_a = turn.diff[: turn.diff.index("diff --git a/b.py")] + "... (diff truncated at 9 bytes)\n"
    assert na.chat_files(repo.dir, [replace(turn, diff=only_a)], tree) == ()


def test_a_detached_head_is_left_alone(repo):
    _git(repo.dir, "checkout", "-q", "--detach")
    repo.turn({"a.py": "two\n"})
    assert next_action(repo.state()) is None


def test_a_project_without_git_has_nothing_to_do(tmp_path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    assert next_action(read_state(store, SessionManager(store), tmp_path, "c", lambda k: False)) is None


def test_the_commit_takes_only_the_named_files(repo):
    repo.write({"mine.txt": "by hand\n"})
    _git(repo.dir, "add", "mine.txt")  # staged by the user, and it must stay so
    repo.turn({"a.py": "two\n", "b.py": None, "sub/new file.py": "x\n"}, prompt="Fix the login\nmore words")
    ok, said = repo.commit()
    assert ok and "Fix the login" in said
    assert _git(repo.dir, "log", "-1", "--format=%B") == "Fix the login"
    assert _git(repo.dir, "show", "--name-only", "--format=", "HEAD").splitlines() == ["a.py", "b.py", "sub/new file.py"]
    assert _git(repo.dir, "status", "--porcelain") == "M  mine.txt"


def test_after_the_commit_the_push_is_next(repo):
    repo.turn({"a.py": "two\n"})
    assert repo.commit()[0]
    assert next_action(repo.state()).text == "⏎ push 1 commit to origin/main"


def test_a_refused_commit_leaves_the_index_as_it_was(repo):
    hook = repo.dir / ".git/hooks/pre-commit"
    hook.parent.mkdir(exist_ok=True)
    hook.write_text("#!/bin/sh\necho no way >&2\nexit 1\n")
    hook.chmod(0o755)
    repo.turn({"a.py": "two\n", "new.py": "x\n"})
    before = _git(repo.dir, "status", "--porcelain")
    ok, said = repo.commit()
    assert not ok and "no way" in said
    assert _git(repo.dir, "status", "--porcelain") == before


def test_the_message_is_the_request_that_led_to_the_change(repo):
    repo.turn({"a.py": "two\n"}, prompt="Fix the login")
    repo.turn({"a.py": "three\n"}, prompt="ok")
    repo.turn({}, check=None, prompt="what does it do?")
    turns = repo.store.load_turns(repo.dir, "c")
    assert na.commit_message(turns, "title") == "Fix the login"


def test_a_message_never_holds_a_secret_or_a_long_line():
    def turn(prompt: str) -> list[SessionTurn]:
        return [SessionTurn.make("claude", prompt, "Done.", "verified", "diff --git a/a b/a\n")]

    assert na.commit_message(turn("use ghp_" + "a1B2" * 9 + " to log in"), "login fix") == "login fix"
    assert len(na.commit_message(turn("word " * 60), "t")) <= 72


def test_a_chat_that_waits_for_you(repo):
    repo.store.ensure_chat(repo.dir, "c-1", "done one")
    repo.store.ensure_chat(repo.dir, "c-2", "login fix")
    repo.store.ensure_chat(repo.dir, "c-3", "broken one")
    for chat, kind in (("c-1", "done"), ("c-3", "failed"), ("c-2", "asks")):
        repo.sessions.mark_unread(repo.dir, chat, label="proj/x", kind=kind)
    assert repo.state().waiting == Waiting(str(repo.dir), "c-2", "login fix", "asks")
    assert repo.state("c-2").waiting.chat_id == "c-3"  # not the chat on screen
    asks = session_key(repo.dir, "c-2")
    assert repo.state(busy=lambda skey: skey == asks).waiting.chat_id == "c-3"  # it works again: nothing to answer


# ── the prompt ──────────────────────────────────────────────────────────────

COMMIT = NextAction("commit", "⏎ commit 2 files · check green", files=("a", "b"))
PUSH = NextAction("push", "⏎ push 2 commits to origin/main")


def _prompt(tmp_path, monkeypatch, action, keys, *, ask=None, running=False, worktree=None):
    """(the grey text, the typed text after `keys`, what the prompt returned or None when it still waits)."""
    monkeypatch.setattr("rat.agy_usage.maybe_sync_async", lambda *a, **k: None)
    monkeypatch.setattr(prompter_mod, "_format_toolbar", lambda *a, **k: "")
    monkeypatch.setattr(prompter_mod.dock, "_short_chat_title", lambda *a, **k: "chat")
    monkeypatch.setattr(prompter_mod.dock, "running_line", lambda *a: "")
    monkeypatch.setattr(prompter_mod, "read_next", lambda *a: action)
    monkeypatch.setattr(na, "SETTLE_S", 0.0)
    sessions = SimpleNamespace(get_draft=lambda *a: "", set_draft=lambda *a: None, get_config=lambda *a: SessionConfig(),
                               get_last_worktree=lambda *a: worktree, state=SimpleNamespace(unread_sessions=[]))
    runtime = SimpleNamespace(running_jobs=lambda *a: [], is_running=lambda k: running, has_live_steer=lambda k: False)
    view = SimpleNamespace(pending_ask={session_key(tmp_path.resolve(), "c"): ask} if ask else {}, drain_events=lambda *a: False)
    engine = SimpleNamespace(cfg=SimpleNamespace(state_dir=tmp_path / "state"), store=None)

    async def run():
        with create_pipe_input() as inp, create_app_session(input=inp, output=DummyOutput()):
            p = TerminalPrompter(engine, sessions, runtime, view, None)
            task = asyncio.ensure_future(p.prompt_once(tmp_path, "c"))

            async def until(ready):
                end = time.monotonic() + 10  # a busy machine may need long; a quick one is done at once
                while not ready() and time.monotonic() < end:
                    await asyncio.sleep(0.02)

            await until(lambda: p.session.app.is_running and (running or p._watch is not None and p._watch.action == action))
            grey = _ANSI.sub("", p.session.placeholder().value)
            buf = p.session.default_buffer
            for key in keys:
                before = buf.text
                inp.send_text(key)
                await until(lambda: task.done() or buf.text != before)  # noqa: B023 - awaited before the next key
            text = buf.text
            if task.done():
                return grey, text, task.result()
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            return grey, text, None

    return asyncio.run(run())


def test_the_prompt_shows_the_action_and_enter_returns_it(tmp_path, monkeypatch):
    grey, _, got = _prompt(tmp_path, monkeypatch, COMMIT, ["\r"])
    assert grey == COMMIT.text and got.kind == "next" and got.next == COMMIT


def test_push_takes_two_enters(tmp_path, monkeypatch):
    grey, text, got = _prompt(tmp_path, monkeypatch, PUSH, ["\r"])
    assert (grey, text, got) == (PUSH.text, "!git push", None)
    _, _, got = _prompt(tmp_path, monkeypatch, PUSH, ["\r", "\r"])
    assert (got.kind, got.text) == ("submit", "!git push")


def test_typing_replaces_the_suggestion(tmp_path, monkeypatch):
    _, _, got = _prompt(tmp_path, monkeypatch, COMMIT, ["hi", "\r"])
    assert (got.kind, got.text) == ("submit", "hi")


def test_enter_with_nothing_to_do_does_nothing(tmp_path, monkeypatch):
    grey, _, got = _prompt(tmp_path, monkeypatch, None, ["\r"])
    assert grey.startswith("Ask anything") and (got.kind, got.text) == ("submit", "")


@pytest.mark.parametrize("busy, starts", [
    ({"running": True}, "Working…"),
    ({"ask": Ask("Which one?", ["a", "b"], 0)}, "press 1–2"),
    ({"worktree": ("p", "b", "diff")}, "A background diff is ready"),
])
def test_other_hints_keep_their_place(tmp_path, monkeypatch, busy, starts):
    grey, _, got = _prompt(tmp_path, monkeypatch, COMMIT, ["\r"], **busy)
    assert grey.startswith(starts) and (got.kind, got.text) == ("submit", "")


def test_a_line_that_just_appeared_does_not_take_the_enter():
    """An Enter pressed in the instant the line shows up was not meant for it."""
    watch = na.Watch(lambda: COMMIT)
    end = time.monotonic() + 5
    while not watch.tick("k") and time.monotonic() < end:
        time.sleep(0.01)
    assert watch.action == COMMIT and not watch.settled()
    time.sleep(na.SETTLE_S + 0.05)
    assert watch.settled()


def test_the_watch_reads_again_only_when_something_changed():
    reads = []
    watch = na.Watch(lambda: reads.append(1))

    def ticks(key):
        for _ in range(20):
            watch.tick(key)
            time.sleep(0.005)

    ticks("a")
    assert len(reads) == 1
    ticks("b")
    assert len(reads) == 2


def test_a_slow_read_never_blocks_the_prompt():
    watch = na.Watch(lambda: time.sleep(1))
    start = time.monotonic()
    for key in "abc":
        watch.tick(key)
    assert time.monotonic() - start < 0.2 and watch.action is None


def test_a_failing_read_shows_the_normal_line():
    def boom():
        raise RuntimeError("boom")

    watch = na.Watch(boom)
    for _ in range(20):
        watch.tick("k")
        time.sleep(0.005)
    assert watch.action is None


# ── what the shell does ─────────────────────────────────────────────────────

def _ctx(repo: Repo, chat: str = "c"):
    entered = []
    return SimpleNamespace(
        cwd=repo.dir, chat_id=chat, sessions=repo.sessions, engine=SimpleNamespace(store=repo.store),
        runtime=SimpleNamespace(is_running=lambda k: False), entered=entered,
        view=SimpleNamespace(enter_session=lambda p, c, _w: entered.append((p, c))))


def _enter(ctx, monkeypatch) -> list[str]:
    """Do what the prompt shows for `ctx`; returns the prompts sent to an agent."""
    sent = []

    async def submit(_ctx, text):
        sent.append(text)

    monkeypatch.setattr(shell, "_assist_and_submit_async", submit)
    asyncio.run(shell._do_next(ctx, shell.read_next(ctx.engine.store, ctx.sessions, ctx.cwd, ctx.chat_id, ctx.runtime.is_running)))
    return sent


def test_enter_commits_for_no_tokens(repo, monkeypatch, capsys):
    repo.turn({"a.py": "two\n"})
    assert _enter(_ctx(repo), monkeypatch) == []
    assert "committed 1 file" in capsys.readouterr().out
    assert _git(repo.dir, "status", "--porcelain") == ""


def test_enter_sends_the_fix(repo, monkeypatch):
    repo.turn({"a.py": "two\n"}, check=1)
    [sent] = _enter(_ctx(repo), monkeypatch)
    assert "run-tests" in sent


def test_enter_goes_to_the_other_chat(repo, monkeypatch):
    monkeypatch.chdir(repo.dir)
    repo.store.ensure_chat(repo.dir, "c-2", "login fix")
    repo.sessions.mark_unread(repo.dir, "c-2", kind="asks")
    ctx = _ctx(repo)
    assert _enter(ctx, monkeypatch) == []
    assert ctx.chat_id == "c-2" and ctx.entered == [(repo.dir, "c-2")]


def test_an_action_that_went_stale_is_not_done(repo, monkeypatch, capsys):
    repo.turn({"a.py": "two\n"})
    shown = shell.read_next(repo.store, repo.sessions, repo.dir, "c", lambda k: False)
    repo.write({"b.py": "by hand\n"})  # no check has seen this
    asyncio.run(shell._do_next(_ctx(repo), shown))
    assert _git(repo.dir, "log", "--oneline").count("\n") == 0
    assert "changed" in capsys.readouterr().out
