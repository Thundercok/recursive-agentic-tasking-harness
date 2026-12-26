"""Tests for fast cached chat listing and `.inbox.jsonl` exclusion."""
from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore


def test_list_chats_caches_by_stat_and_ignores_inbox(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = store.load_state()
    cid = store.create_chat(proj, state, title="Main")
    store.append_turn(
        proj,
        SessionTurn("2026-12-21T00:00:00+00:00", "agy-gemini", "hi", "hello", "ok"),
        chat_id=cid,
    )
    (store._chat_file(proj, cid).parent / f"{cid}.inbox.jsonl").write_text('{"prompt":"pending msg"}\n', encoding="utf-8")

    first = store.list_chats(proj)
    assert [c.chat_id for c in first] == [cid]
    assert first[0].turns == 1

    # Second call with unchanged file stats must reuse cache without re-reading turn counts.
    with patch.object(store, "turn_count", side_effect=AssertionError("should hit cache")):
        second = store.list_chats(proj)
    assert second == first

    # Appending a turn invalidates the cache entry.
    store.append_turn(
        proj,
        SessionTurn("2026-12-21T00:01:00+00:00", "agy-gemini", "next", "done", "ok"),
        chat_id=cid,
    )
    third = store.list_chats(proj)
    assert third[0].turns == 2


def test_list_archived_chats_skips_open_chats(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = store.load_state()
    c_open = store.create_chat(proj, state, title="Open")
    c_arch = store.create_chat(proj, state, title="Archived")
    store.append_turn(
        proj,
        SessionTurn("2026-12-21T00:00:00+00:00", "agy-gemini", "a", "b", "ok"),
        chat_id=c_open,
    )
    store.append_turn(
        proj,
        SessionTurn("2026-12-21T00:00:00+00:00", "agy-gemini", "x", "y", "ok"),
        chat_id=c_arch,
    )
    store.archive_chat(proj, c_arch, state)

    with patch.object(store, "list_chats", side_effect=AssertionError("should not rescan open chats")):
        arch = store.list_archived_chats(proj)
    assert [c.chat_id for c in arch] == [c_arch]
    assert arch[0].title == "Archived"
