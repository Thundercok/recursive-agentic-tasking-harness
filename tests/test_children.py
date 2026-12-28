"""A chat opens smaller chats by itself, they may open their own, and it goes on when they have ended."""
from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import children, jobs, subchat
from rat.children import Refused, WAKE_HEAD
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ChatNote, ExecutionManager, deliver_subchat_result
from rat.session import SessionConfig, SessionManager, session_key
from rat.store import SessionTurn

TOP = "c-top"


class Shell:
    """The real manager and store, with turns that end when the test says so."""

    def __init__(self, tmp_path: Path, monkeypatch) -> None:
        self.proj = (tmp_path / "p").resolve()
        self.proj.mkdir()
        self.engine = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
        self.store = self.engine.store
        self.em = ExecutionManager(self.engine, SessionManager(self.store))
        self.sent: list[tuple[str, str]] = []
        self.busy: set[str] = set()
        monkeypatch.setattr(self.em, "submit", self._submit)
        monkeypatch.setattr(self.em, "is_running", lambda skey: skey in self.busy)
        monkeypatch.setattr(self.em, "running_in", lambda project: bool(self.busy))

    def _submit(self, project, chat_id, prompt, config=None, **kw):
        self.sent.append((chat_id, prompt))
        self.busy.add(session_key(project, chat_id))
        return "started", None, []

    def open(self, parent: str, *tasks: str) -> list[str]:
        return children.open_children(self.store, self.proj, parent, list(tasks), owner=os.getpid())

    def end(self, chat_id: str, text: str = "ok", *, tokens: int = 1000, code: int = 0, cancelled: bool = False) -> None:
        self.busy.discard(session_key(self.proj, chat_id))
        self.store.append_turn(self.proj, SessionTurn.make("claude", "job", text, "verified", tokens=tokens), chat_id=chat_id)
        out = SimpleNamespace(response_text=text, result=SimpleNamespace(exit_code=code))
        deliver_subchat_result(self.store, self.proj, chat_id, chat_id, out, None, cancelled=cancelled)

    def open_id(self, parent: str, n: int) -> str:
        return [c for c, link in subchat.load_links(self.store, self.proj).items() if link.get("parent") == parent][n]

    def poll(self) -> list[tuple[str, str]]:
        self.sent.clear()
        self.em.run_children()
        return list(self.sent)

    def status(self, chat_id: str) -> str:
        return subchat.load_links(self.store, self.proj)[chat_id]["status"]


@pytest.fixture
def sh(tmp_path: Path, monkeypatch) -> Shell:
    return Shell(tmp_path, monkeypatch)


def test_children_run_one_at_a_time_and_then_the_parent_goes_on(sh: Shell) -> None:
    sh.busy.add(session_key(sh.proj, TOP))
    a, b = sh.open(TOP, "read the pages", "write the tests")
    assert sh.poll() == []  # the parent's own turn is not over
    sh.end(TOP, "opened two")

    (cid, prompt), = sh.poll()
    assert cid == a and "Job: read the pages" in prompt and "Do not commit" in prompt
    assert sh.poll() == []  # b waits for a
    sh.end(a, "12 pages read")
    assert [c for c, _ in sh.poll()] == [b]
    sh.end(b, "3 tests", code=1)

    (cid, prompt), = sh.poll()
    assert cid == TOP and prompt.startswith(WAKE_HEAD)
    assert "12 pages read" in prompt and "failed" in prompt and "3 tests" in prompt
    sh.end(TOP, "all done")
    assert sh.poll() == []  # told once


def test_a_child_with_its_own_children_ends_after_them(sh: Shell) -> None:
    a, = sh.open(TOP, "read images")
    sh.poll()
    a1, = sh.open(a, "find the images")
    sh.end(a, "I opened one")
    assert sh.status(a) == "open"
    assert [c for c, _ in sh.poll()] == [a1]
    sh.end(a1, "found 4 images")
    (cid, prompt), = sh.poll()
    assert cid == a and "found 4 images" in prompt  # not the top chat: a is not finished
    sh.end(a, "read all 4 images")
    (cid, prompt), = sh.poll()
    assert cid == TOP and "read all 4 images" in prompt and "found 4 images" not in prompt


def test_limits(sh: Shell, monkeypatch) -> None:
    a, = sh.open(TOP, "one")
    b, = sh.open(a, "two")
    with pytest.raises(Refused, match="deepest"):
        sh.open(b, "three")
    with pytest.raises(Refused, match="6"):
        sh.open(TOP, *"abcdef")  # one is open already
    with pytest.raises(Refused, match="job"):
        sh.open(TOP, "  ")
    sh.open(TOP, *"abcde")
    sh.open(a, *"abcde")
    with pytest.raises(Refused, match="12"):
        sh.open(sh.open_id(TOP, 1), "one more")


def test_the_token_cap_is_shared_and_what_is_left_is_skipped(sh: Shell, monkeypatch) -> None:
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "50000")
    a, b = sh.open(TOP, "one", "two")
    sh.poll()
    a1, = sh.open(a, "inner")
    sh.end(a, "opened", tokens=60_000)
    with pytest.raises(Refused, match="token"):
        sh.open(TOP, "three")
    sent = sh.poll()
    assert sh.status(a1) == sh.status(b) == "skipped"
    assert [c for c, _ in sent] == [a] and "not started" in sent[0][1]


def test_a_new_message_from_the_user_gets_a_fresh_cap_but_the_wake_up_does_not(sh: Shell, monkeypatch) -> None:
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "50000")
    a, = sh.open(TOP, "one")
    sh.poll()
    sh.end(a, tokens=60_000)
    children.new_request(sh.store, sh.proj, TOP, WAKE_HEAD + " …")
    children.new_request(sh.store, sh.proj, TOP, "[JOB 12 finished: exit 0]")
    with pytest.raises(Refused):
        sh.open(TOP, "two")
    children.new_request(sh.store, sh.proj, TOP, "now do the next thing")
    assert sh.open(TOP, "two")


def test_a_child_that_asks_waits_for_the_answer(sh: Shell) -> None:
    a, = sh.open(TOP, "one")
    sh.poll()
    sh.end(a, "Two ways.\n<ask>\nWhich language?\n1. English *\n2. Vietnamese\n</ask>")
    assert sh.status(a) == "asks" and sh.poll() == []
    sh.end(a, "English it is")  # the user answered in that chat
    (cid, prompt), = sh.poll()
    assert cid == TOP and "English it is" in prompt


def test_stopping_the_parent_drops_what_has_not_started(sh: Shell) -> None:
    a, b = sh.open(TOP, "one", "two")
    sh.end(TOP, "stopped", cancelled=True)
    assert sh.status(a) == sh.status(b) == "cancelled" and sh.poll() == []


def test_a_child_lost_with_its_process_does_not_block_the_parent(sh: Shell) -> None:
    a, = sh.open(TOP, "one")
    sh.poll()
    sh.busy.clear()  # it ended without a word: a kill, a reboot
    assert sh.poll() == []  # looked at twice: a turn that is just starting is not running yet either
    (cid, prompt), = sh.poll()
    assert cid == TOP and "stopped without a result" in prompt and sh.status(a) == "failed"


def test_another_open_window_keeps_its_children_and_old_ones_are_dropped(sh: Shell, monkeypatch) -> None:
    a, = children.open_children(sh.store, sh.proj, TOP, ["one"], owner=os.getppid())
    assert sh.poll() == []  # that window is alive and runs it
    monkeypatch.setattr(jobs, "_alive", lambda pid: False)
    monkeypatch.setattr(children.time, "time", lambda: children_now + 7200)
    assert sh.poll() == [] and sh.status(a) == "cancelled"


def test_the_parent_is_told_in_one_line_what_starts_and_ends(sh: Shell) -> None:
    a, = sh.open(TOP, "read the pages")
    sh.poll()
    sh.end(a)
    sh.poll()
    notes = []
    while not sh.em.event_queue.empty():
        ev = sh.em.event_queue.get()
        if isinstance(ev, ChatNote):
            notes.append((ev.session_key, ev.text))
    assert [k for k, _ in notes] == [session_key(sh.proj, TOP)] * 2
    assert "read the pages" in notes[0][1] and "done" in notes[1][1]


def test_a_child_works_like_its_parent_and_the_cheap_lane_is_not_forced(sh: Shell, monkeypatch) -> None:
    seen = []
    sh.em.sessions.set_config(sh.proj, TOP, SessionConfig(agent="claude", model="opus", mode="auto", effort="high"))
    monkeypatch.setattr(sh.em, "submit", lambda p, c, prompt, config=None, **kw: seen.append(config) or ("started", None, []))
    sh.open(TOP, "one")
    sh.em.run_children()
    assert (seen[0].agent, seen[0].model, seen[0].mode, seen[0].effort) == ("claude", "opus", "build", "high")


def test_a_grandchild_gets_the_notes_of_the_chat_the_user_types_in(sh: Shell) -> None:
    from rat.ledger import StateEvent

    sh.store.append_ledger_events(sh.proj, [StateEvent(turn=1, type="decision", key="db", value="sqlite", source="user")], chat_id=TOP)
    a, = sh.open(TOP, "one")
    b, = sh.open(a, "two")
    assert subchat.notes_from(sh.store, sh.proj, b) == TOP
    assert subchat.notes_from(sh.store, sh.proj, TOP) is None


def test_the_agent_is_told_how_only_where_it_works(sh: Shell, monkeypatch, tmp_path: Path) -> None:
    assert children.prompt_hint(sh.store, sh.proj, TOP) == ""
    monkeypatch.setattr(jobs, "OWNER_PID", os.getpid())
    with jobs.for_chat(tmp_path / "state", sh.proj, TOP):
        assert "rat.children open" in children.prompt_hint(sh.store, sh.proj, TOP)
        a, = sh.open(TOP, "one")
        b, = sh.open(a, "two")
        assert children.prompt_hint(sh.store, sh.proj, b) == ""


def test_the_command_the_agent_runs(sh: Shell, monkeypatch, tmp_path: Path, capsys) -> None:
    for k, v in {"RAT_JOBS_DIR": tmp_path / "state" / "jobs", "RAT_JOB_PROJECT": sh.proj, "RAT_JOB_CHAT": TOP,
                 "RAT_JOB_OWNER": os.getpid()}.items():
        monkeypatch.setenv(k, str(v))
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    assert children.main(["open", "--", "one job", "another job"]) == 0
    assert "End your turn now" in capsys.readouterr().out
    assert [link["task"] for link in subchat.load_links(sh.store, sh.proj).values() if link.get("task")] == ["one job", "another job"]
    assert children.main(["open", "--", *"abcdef"]) == 1
    assert "do the work here" in capsys.readouterr().err
    monkeypatch.delenv("RAT_JOB_CHAT")
    assert children.main(["open", "--", "x"]) == 1


def test_a_child_is_called_by_the_name_its_job_starts_with(sh: Shell) -> None:
    ids = sh.open(TOP, "circle area: Work in /private/tmp/x. Create area.py", "Work in /private/tmp/x: create b.py and " + "y" * 60,
                  "one line\nmore")
    assert [sh.store.get_chat_title(sh.proj, c) for c in ids] == [
        "↳ circle area", "↳ Work in /private/tmp/x: create b.py and " + "y" * 18, "↳ one line"]
    sh.poll()
    assert "↳ started: circle area ·" in sh.em.event_queue.get().text


def test_the_switcher_shows_the_family(sh: Shell) -> None:
    from rat.commands.pickers import chat_items

    sh.store.append_turn(sh.proj, SessionTurn.make("claude", "export the PDF", "ok", "verified"), chat_id=TOP)
    a, = sh.open(TOP, "read images")
    b, = sh.open(a, "find images")
    ctx = SimpleNamespace(cwd=sh.proj, chat_id=TOP, sessions=sh.em.sessions, runtime=sh.em, engine=sh.engine)
    rows = [row for _, row in chat_items(ctx)]
    at = {t: next(i for i, r in enumerate(rows) if t in r) for t in ("export the PDF", "read images", "find images")}
    assert at["export the PDF"] < at["read images"] < at["find images"]
    assert rows[at["read images"]].index("read images") < rows[at["find images"]].index("find images")
    assert "waits its turn" in rows[at["find images"]]
    sh.poll()
    sh.end(a, "opened one")
    row = next(r for _, r in chat_items(ctx) if "read images" in r)
    assert "waits for its smaller chats" in row


children_now = __import__("time").time()
