"""tools/start_fresh.py: every chat and log is kept for training, and RAT opens with empty projects."""
from __future__ import annotations

import importlib.util
import json
import time
from pathlib import Path

import pytest

from rat import chat_index

_spec = importlib.util.spec_from_file_location("start_fresh", Path(__file__).resolve().parent.parent / "tools" / "start_fresh.py")
start_fresh = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(start_fresh)


def _machine(tmp: Path) -> tuple[Path, Path, Path, Path]:
    state = tmp / "state" / "agent-p"
    (state / "sessions" / "app_1").mkdir(parents=True)
    (state / "sessions" / "app_1" / "c-1.jsonl").write_text('{"prompt": "hi"}\n')
    (state / "raw").mkdir()
    (state / "raw" / "run.json").write_text("{}")
    (state / "runlog.jsonl").write_text("{}\n")
    (state / "claude_limits.json").write_text('{"five_hour": 1}')
    (state / "wakeup_state.json").write_text(json.dumps({
        "pinned_agent": "claude", "effort": "high", "last_project": "/x", "active_chats": {"app_1": "c-1"}}))
    (tmp / "state" / "rat").symlink_to(state)
    claude, agy = tmp / "claude", tmp / "agy"
    (claude / "projects" / "-app").mkdir(parents=True)
    (claude / "projects" / "-app" / "s.jsonl").write_text("{}\n")
    (agy / "brain" / "x").mkdir(parents=True)
    (agy / "brain" / "x" / "t.jsonl").write_text("{}\n")
    (agy / "conversation_summaries.db").write_text("db")
    return tmp / "state" / "rat", claude, agy, tmp / "training"


def test_everything_is_kept_and_rat_starts_empty(tmp_path):
    link, claude, agy, store = _machine(tmp_path)
    (tmp_path / "desk.json").write_text("{}")
    before = time.time()
    kept = start_fresh.start_fresh(link, claude, agy, tmp_path / "desk.json", store, "2026-12-30")

    assert (kept / "rat" / "sessions" / "app_1" / "c-1.jsonl").read_text() == '{"prompt": "hi"}\n'
    assert (kept / "rat" / "raw" / "run.json").exists() and (kept / "rat" / "runlog.jsonl").exists()
    assert (kept / "claude-code" / "-app" / "s.jsonl").exists()
    assert (kept / "antigravity" / "brain" / "x" / "t.jsonl").exists()
    assert (kept / "antigravity" / "conversation_summaries.db").exists()
    assert (kept / "web-desk" / "desk.json").exists()
    assert (claude / "projects" / "-app" / "s.jsonl").exists() and (agy / "brain" / "x" / "t.jsonl").exists()  # the apps keep theirs
    assert json.loads((kept / "manifest.json").read_text())["rat"]["files"] == 5
    assert kept.stat().st_mode & 0o077 == 0  # chats can hold secrets

    assert link.is_symlink() and link.is_dir()
    assert not (link / "sessions").exists() and not (link / "runlog.jsonl").exists()
    assert json.loads((link / "wakeup_state.json").read_text()) == {"pinned_agent": "claude", "effort": "high"}
    assert (link / "claude_limits.json").exists()  # the limit is still the same limit
    assert chat_index.started_at(link) >= before


def test_it_never_writes_over_an_earlier_store(tmp_path):
    link, claude, agy, store = _machine(tmp_path)
    (store / "2026-12-30").mkdir(parents=True)
    with pytest.raises(SystemExit):
        start_fresh.start_fresh(link, claude, agy, tmp_path / "desk.json", store, "2026-12-30")
    assert (link / "sessions" / "app_1" / "c-1.jsonl").exists()


def test_it_waits_for_a_running_turn(tmp_path, monkeypatch):
    link, claude, agy, store = _machine(tmp_path)
    monkeypatch.setattr(start_fresh, "live_turns", lambda d: iter([object()]))
    with pytest.raises(SystemExit):
        start_fresh.start_fresh(link, claude, agy, tmp_path / "desk.json", store, "2026-12-30")
    assert (link / "sessions").exists() and not store.exists()
