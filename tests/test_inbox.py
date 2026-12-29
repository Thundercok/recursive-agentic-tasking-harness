"""Chats with no project live in one shared folder; the terminal and the web app must mean the same one."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat import board, desk_turn
from rat.commands import cmd_session
from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


@pytest.fixture
def inbox(tmp_path, monkeypatch) -> Path:
    folder = tmp_path / "_inbox"
    monkeypatch.setattr(board, "INBOX_DIR", folder)
    return folder


def test_the_first_message_to_the_inbox_makes_its_folder(tmp_path, inbox):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    assert not inbox.exists()
    assert desk_turn.place(store, store.load_state(), "_inbox", "c-1") == inbox.resolve()
    assert inbox.is_dir()


def test_an_inbox_chat_can_be_read_back(tmp_path, inbox):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    folder = desk_turn.place(store, store.load_state(), "_inbox", "c-1")
    store.append_turn(folder, SessionTurn.make("claude", "hi", "Hello.", "verified"), chat_id="c-1")
    found = board.find_project(store.load_state(), "_inbox", allow_archived_slugs=True, store=store)
    root, _members = board.repo_member_dirs(found, store.load_state())
    assert [t.response for t in store.load_turns(root, chat_id="c-1")] == ["Hello."]


def test_an_unknown_project_is_still_refused(tmp_path, inbox):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    with pytest.raises(ValueError, match="nowhere"):
        desk_turn.place(store, store.load_state(), "nowhere", "c-1")
    assert not inbox.exists()


def test_the_terminal_uses_the_same_folder():
    assert not hasattr(cmd_session, "INBOX_DIR") or cmd_session.INBOX_DIR == board.INBOX_DIR
