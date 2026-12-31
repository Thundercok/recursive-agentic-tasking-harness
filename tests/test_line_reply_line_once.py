"""The line's payload: each chat's reply line goes out once (the job's summary; the board leaves `settled` out for a chat
that is on the line) and no longer than the Desk shows (280 characters, ending in an ellipsis when cut)."""
from __future__ import annotations

import subprocess

from rat.ask import LIST_LINE_MAX, list_line
from rat.board import board
from rat.config import WakeupConfig
from rat.line import line_with_boards
from rat.store import SessionTurn, WorkspaceStore

LONG = "answer " * 200  # one 1,400-character first line of prose


def test_list_line_cuts_only_what_is_too_long():
    assert list_line("short line") == "short line"
    assert list_line("x" * LIST_LINE_MAX) == "x" * LIST_LINE_MAX
    cut = list_line(LONG)
    assert len(cut) <= LIST_LINE_MAX and cut.endswith("…") and LONG.startswith(cut[:-1])


def _world(tmp_path):
    repo = tmp_path / "app"
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = store.load_state()
    state.recent_projects = [str(repo)]
    store.append_turn(repo, SessionTurn.make("claude_code", "hello", LONG + "\n\nmore", "verified"), chat_id="c-long")
    store.append_turn(repo, SessionTurn.make("claude_code", "hi", "Done.", "verified"), chat_id="c-short")
    return store, state, repo


def test_the_line_sends_each_reply_line_once_and_cut(tmp_path):
    store, state, repo = _world(tmp_path)
    out = line_with_boards(store, state, repo, archived=True, boards=5)
    jobs = {j["id"]: j for p in out["projects"] for j in p["jobs"]}
    assert jobs["c-long"]["summary"] == list_line(LONG.strip())
    assert len(jobs["c-long"]["summary"]) <= LIST_LINE_MAX
    assert jobs["c-short"]["summary"] == "Done."
    sessions = {s["id"]: s for s in out["boards"][0]["sessions"]}
    assert set(sessions) == {"c-long", "c-short"}
    assert all("settled" not in s for s in sessions.values()), "the job's summary already carries it"
    assert len(out.__repr__()) < len(LONG) * 2  # the long line is in the payload at most once, and cut


def test_the_board_on_its_own_still_sends_settled_cut(tmp_path):
    store, state, repo = _world(tmp_path)
    sessions = {s["id"]: s for s in board(store, repo.resolve(), state)["sessions"]}
    assert sessions["c-long"]["settled"] == list_line(LONG.strip())
    assert len(sessions["c-long"]["settled"]) <= LIST_LINE_MAX
    assert sessions["c-short"]["settled"] == "Done."
