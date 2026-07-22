"""Diffs over MAX_DIFF_BYTES live in raw/ patches, not in the chat file (control-room plan, Task 2.0).
Gate 0 found 157 MB and 102 MB chat files from before the 2 MB cap, which made a switch take up to 997 ms."""
from __future__ import annotations

import json
from pathlib import Path

from rat.cli import main
from rat.config import WakeupConfig
from rat.store import SessionTurn, WorkspaceStore
from rat.worktree import MAX_DIFF_BYTES

BIG = 5 * 1024 * 1024


def _big_diff() -> str:
    line = "+" + "x" * 99 + "\n"
    return "diff --git a/f b/f\n" + line * (BIG // len(line))


def _store(tmp_path: Path) -> tuple[WorkspaceStore, Path]:
    proj = tmp_path / "p"
    proj.mkdir()
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state")), proj


def _write_old_file(store: WorkspaceStore, proj: Path, diff: str) -> Path:
    """A chat file as it was written before the cap: the whole diff in the turn line."""
    fp = store._chat_file(proj, "c-1")
    fp.parent.mkdir(parents=True, exist_ok=True)
    turns = [SessionTurn.make("claude", "one", "first", "verified"),
             SessionTurn.make("claude", "two", "second", "verified", diff=diff),
             SessionTurn.make("claude", "three", "third", "low")]
    from dataclasses import asdict

    fp.write_text("".join(json.dumps(asdict(t), ensure_ascii=False) + "\n" for t in turns), encoding="utf-8")
    return fp


def test_slim_moves_big_diff_out(tmp_path):
    store, proj = _store(tmp_path)
    diff = _big_diff()
    fp = _write_old_file(store, proj, diff)
    saved = store.slim_chat_file(fp)
    assert saved > 0
    assert fp.stat().st_size < 2.1 * 1024 * 1024
    turns = store.load_turns(proj, chat_id="c-1", limit=0)
    assert [(t.prompt, t.response) for t in turns] == [("one", "first"), ("two", "second"), ("three", "third")]
    last = turns[1].diff.splitlines()[-1]
    assert last.startswith("[diff cut: whole diff in ") and last.endswith(".patch]")
    patch = Path(last[len("[diff cut: whole diff in "):-1])
    assert patch.parent == store.cfg.raw_dir
    assert patch.read_text(encoding="utf-8") == diff
    assert len(turns[1].diff.encode()) <= MAX_DIFF_BYTES + 200


def test_slim_twice_saves_nothing(tmp_path):
    store, proj = _store(tmp_path)
    fp = _write_old_file(store, proj, _big_diff())
    store.slim_chat_file(fp)
    assert store.slim_chat_file(fp) == 0


def test_append_turn_stores_cut_diff(tmp_path):
    store, proj = _store(tmp_path)
    diff = _big_diff()
    fp = store.append_turn(proj, SessionTurn.make("claude", "go", "done", "verified", diff=diff), chat_id="c-2")
    assert fp.stat().st_size < 2.1 * 1024 * 1024
    t = store.load_turns(proj, chat_id="c-2", limit=0)[0]
    assert "[diff cut: whole diff in " in t.diff
    patch = Path(t.diff.splitlines()[-1][len("[diff cut: whole diff in "):-1])
    assert patch.read_text(encoding="utf-8") == diff


def test_slim_chats_dry_run_changes_nothing(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    store, proj = _store(tmp_path)
    fp = _write_old_file(store, proj, _big_diff())
    before = fp.read_bytes()
    assert main(["slim-chats", "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert fp.name in out and "MB" in out
    assert fp.read_bytes() == before
    assert not (tmp_path / "state" / "backups").exists()
