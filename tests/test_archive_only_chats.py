"""Of rat's state, only chat logs are archive entries: rat.log, wakeup_state.json and the other files rat keeps for
itself are not listed, not searchable and not read as chats."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from rat.archive import ArchiveRoots, archive_summary, list_entries, read_entry, search_archive

CHAT = "sessions/proj_1234abcd/c-1a2b3c.jsonl"


def _roots(tmp_path: Path) -> ArchiveRoots:
    state = tmp_path / "state"
    files = {
        CHAT: json.dumps({"prompt": "Fix the desk layout", "response": "done"}) + "\n",
        "sessions/legacy_9876fedc.jsonl": json.dumps({"prompt": "An old desk chat"}) + "\n",
        "rat.log": "2026-12-31 desk: started\n2026-12-31 desk: turn ended\n",
        "wakeup_state.json": json.dumps({"recent_projects": ["/w/proj"], "last_project": "/w/proj"}),
        "app_chats.json": json.dumps({"desk": 1}),
        "runlog.jsonl": json.dumps({"event": "desk"}) + "\n",
        "notes.md": "desk notes\n",
        "sessions/proj_1234abcd/_archived.json": "[]",
        "sessions/proj_1234abcd/_chats.json": json.dumps({"c-1a2b3c": "desk"}),
        "sessions/proj_1234abcd/c-1a2b3c.inbox.jsonl": json.dumps({"text": "desk"}) + "\n",
        "sessions/proj_1234abcd/c-1a2b3c.ledger.json": json.dumps({"desk": 1}),
        "jobs/j1.log": "desk job output\n",
        "trees/t1/tree.json": json.dumps({"goal": "desk"}),
    }
    for rel, text in files.items():
        p = state / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
    return ArchiveRoots(claude=tmp_path / "c", antigravity=tmp_path / "a", rat_state=state, docs=tmp_path / "d")


def test_only_chat_logs_are_listed(tmp_path):
    roots = _roots(tmp_path)
    ids = sorted(e.id for e in list_entries(source="rat_state", limit=200, roots=roots))
    assert ids == ["sessions/legacy_9876fedc.jsonl", CHAT]
    assert archive_summary(roots)["sources"]["rat_state"]["count"] == 2


def test_rats_own_files_are_not_searchable(tmp_path):
    roots = _roots(tmp_path)
    assert search_archive("recent_projects", source="rat_state", roots=roots) == []
    hits = search_archive("desk", source="rat_state", limit=50, roots=roots)
    assert {h.id for h in hits} == {CHAT, "sessions/legacy_9876fedc.jsonl"}


@pytest.mark.parametrize("entry", ["wakeup_state.json", "rat.log", "jobs/j1.log", "sessions/proj_1234abcd/_chats.json"])
def test_rats_own_files_are_not_read_as_chats(tmp_path, entry):
    roots = _roots(tmp_path)
    with pytest.raises(ValueError):
        read_entry("rat_state", entry, roots=roots)
    assert read_entry("rat_state", CHAT, roots=roots)["content"]
