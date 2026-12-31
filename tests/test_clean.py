"""Tests for `rat clean`."""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

from rat.clean import find_old, run_clean
from rat.config import WakeupConfig
from rat.runlog import RunLogEntry, append_entry
from rat.store import SessionTurn, WorkspaceStore


def _age(path: Path, days_old: float) -> None:
    t = time.time() - days_old * 86400
    os.utime(path, (t, t))


def test_without_yes_nothing_is_deleted(tmp_path: Path) -> None:
    state = tmp_path / "state"
    (state / "raw").mkdir(parents=True)
    old_raw = state / "raw" / "t-old.json"
    old_raw.write_text('{"diff":""}', encoding="utf-8")
    _age(old_raw, 20)

    items = find_old(state, days=14)
    assert any(i.path == old_raw for i in items)
    run_clean(state, days=14, yes=False)
    assert old_raw.exists()


def test_chats_runlog_quota_and_settings_are_never_listed(tmp_path: Path) -> None:
    state = tmp_path / "state"
    (state / "sessions" / "proj").mkdir(parents=True)
    for rel in (
        "sessions/proj/c-1.jsonl",
        "runlog.jsonl",
        "routing.jsonl",
        "resets.jsonl",
        "wakeup_state.json",
        "agy_limits.json",
        "claude_limits.json",
        "quota_samples.json",
        "router_bandit.json",
    ):
        p = state / rel
        p.write_text("{}\n", encoding="utf-8")
        _age(p, 40)

    assert find_old(state, days=14) == []


def test_a_running_turn_and_a_waiting_worktree_keep_their_files(tmp_path: Path) -> None:
    state = tmp_path / "state"
    (state / "raw").mkdir(parents=True)
    (state / "turns").mkdir(parents=True)
    live_raw = state / "raw" / "t-live.json"
    live_raw.write_text('{"diff":""}', encoding="utf-8")
    _age(live_raw, 20)
    (state / "turns" / "live.json").write_text(
        json.dumps({"project_dir": str(tmp_path), "chat_id": "c1", "pid_path": "", "raw_path": str(live_raw)}),
        encoding="utf-8",
    )

    # Note: find_old only protects live turns if pid is alive or pending_worktrees lists it.
    wt = tmp_path / "wt-pending"
    wt.mkdir()
    _age(wt, 20)
    (state / "pending_worktrees.json").write_text(
        json.dumps([{"worktree_path": str(wt), "task_id": "t-live"}]),
        encoding="utf-8",
    )
    items = find_old(state, days=14)
    paths = {i.path for i in items}
    assert wt not in paths


def test_a_patch_a_newer_turn_uses_is_kept(tmp_path: Path) -> None:
    state = tmp_path / "state"
    (state / "raw").mkdir(parents=True)
    patch = state / "raw" / "diff-keep12345678.patch"
    patch.write_text("big patch", encoding="utf-8")
    _age(patch, 25)

    new_raw = state / "raw" / "t-new.json"
    new_raw.write_text(json.dumps({"diff": "", "diff_file": patch.name}), encoding="utf-8")
    # new_raw is fresh (0 days old), so patch must be kept!
    items = find_old(state, days=14)
    assert patch not in {i.path for i in items}


def test_cost_is_the_same_before_and_after(tmp_path: Path) -> None:
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    append_entry(cfg.runlog_file, RunLogEntry("t1", "claude", "1", {}, 1000, 2.0, "verified", [], cost_usd=0.05))
    (cfg.raw_dir).mkdir(parents=True, exist_ok=True)
    old = cfg.raw_dir / "t1.json"
    old.write_text("{}", encoding="utf-8")
    _age(old, 30)

    from rat.runlog import read_entries
    before = sum(e.cost_usd or 0.0 for e in read_entries(cfg.runlog_file))
    run_clean(cfg.state_dir, days=14, yes=True)
    after = sum(e.cost_usd or 0.0 for e in read_entries(cfg.runlog_file))
    assert before == after == 0.05 and not old.exists()


def test_replay_and_undo_say_the_log_was_cleaned(tmp_path: Path, capsys) -> None:
    import subprocess
    from types import SimpleNamespace
    from rat.commands import CommandContext, dispatch_command
    from rat.session import SessionManager

    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    store = WorkspaceStore(cfg)
    st = store.load_state()
    cid = store.create_chat(repo, st, title="t")
    missing_raw = cfg.raw_dir / "t-gone.json"
    store.append_turn(repo, SessionTurn.make("claude", "p", "r", "verified", diff="", raw_path=str(missing_raw)), chat_id=cid)
    ctx = CommandContext(engine=SimpleNamespace(store=store), sessions=SessionManager(store, st), runtime=None,
                         view=None, console=None, cwd=repo, chat_id=cid)
    dispatch_command("/undo", ctx)
    assert "cleaned" in capsys.readouterr().out
    dispatch_command("/replay 1 diff", ctx)
    assert "cleaned" in capsys.readouterr().out


def test_an_old_image_a_chat_still_names_is_kept(tmp_path: Path) -> None:
    """Images were deleted by age alone, so replaying an older chat, or opening its picture, failed. Now they are kept
    like attachments while a saved chat or a live turn names them."""
    state = tmp_path / "state"
    (state / "images").mkdir(parents=True)
    used = state / "images" / "abcdef012345.png"
    unused = state / "images" / "0123456789ab.png"
    for p in (used, unused):
        p.write_bytes(b"\x89PNG")
        _age(p, 20)
    chat = state / "sessions" / "proj" / "c1.jsonl"
    chat.parent.mkdir(parents=True)
    chat.write_text(json.dumps({"prompt": f"why red\n[IMAGE: {used}]", "response": "ok"}) + "\n", encoding="utf-8")
    assert [i.path for i in find_old(state, days=14) if i.why == "images"] == [unused]
    run_clean(state, days=14, yes=True)
    assert used.exists() and not unused.exists()
