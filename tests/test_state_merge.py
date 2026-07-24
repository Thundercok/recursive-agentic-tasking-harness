"""Two processes share wakeup_state.json, the router file and the fail-streak file: one's save keeps what the other wrote.

A turn host loads these at turn start and saves at turn end, minutes later; the shell saves in between."""
from __future__ import annotations

import json
from pathlib import Path

from rat.config import WakeupConfig
from rat.jsonio import merge_write_json
from rat.learned_router import LearnedRouter
from rat.store import WorkspaceStore
from rat.turn_budget import FailStreaks


def _two(tmp_path: Path):
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    a, b = WorkspaceStore(cfg), WorkspaceStore(cfg)
    return cfg, a, a.load_state(), b, b.load_state()


def _disk(cfg: WakeupConfig) -> dict:
    return json.loads(cfg.state_file.read_text(encoding="utf-8"))


def test_each_process_keeps_its_own_conversation_id(tmp_path: Path):
    cfg, a, sa, b, sb = _two(tmp_path)
    a.set_conversation_id(tmp_path, "claude", "conv-a", sa, chat_id="c1")
    b.set_conversation_id(tmp_path, "claude", "conv-b", sb, chat_id="c2")
    ids = _disk(cfg)["conversation_ids"]
    assert sorted(ids.values()) == ["conv-a", "conv-b"]


def test_a_save_brings_in_what_the_other_wrote(tmp_path: Path):
    cfg, a, sa, b, sb = _two(tmp_path)
    b.set_conversation_id(tmp_path, "claude", "conv-b", sb, chat_id="c2")
    sa.lean_mode = False
    a.save_state(sa)
    assert list(sa.conversation_ids.values()) == ["conv-b"]
    assert _disk(cfg)["lean_mode"] is False


def test_clearing_a_chat_clears_an_id_another_process_wrote(tmp_path: Path):
    cfg, a, sa, b, sb = _two(tmp_path)
    b.set_conversation_id(tmp_path, "claude", "conv-b", sb, chat_id="c1")
    a.clear_conversation_ids_for_chat(tmp_path, sa, chat_id="c1")
    assert _disk(cfg)["conversation_ids"] == {}


def test_unchanged_top_level_values_are_not_rolled_back(tmp_path: Path):
    cfg, a, sa, b, sb = _two(tmp_path)
    sb.effort = "high"
    b.save_state(sb)
    sa.unread_sessions = ["x"]
    a.save_state(sa)
    d = _disk(cfg)
    assert (d["effort"], d["unread_sessions"]) == ("high", ["x"])


def test_diet_savings_from_two_processes_add_up(tmp_path: Path):
    cfg, a, sa, b, sb = _two(tmp_path)
    a.record_diet_savings(sa, "lean_saved_tokens", 10)
    b.record_diet_savings(sb, "lean_saved_tokens", 5)
    assert _disk(cfg)["diet_stats"]["lean_saved_tokens"] == 15


def test_merge_write_keeps_our_delete_and_their_add(tmp_path: Path):
    p = tmp_path / "f.json"
    p.write_text(json.dumps({"m": {"x": 1, "y": 2, "z": 3}}), encoding="utf-8")
    merged = merge_write_json(p, {"m": {"x": 1, "y": 2}}, {"m": {"x": 1}})
    assert merged == {"m": {"x": 1, "z": 3}}
    assert json.loads(p.read_text(encoding="utf-8")) == merged


def test_router_observations_from_two_processes_both_count(tmp_path: Path):
    p = tmp_path / "router.json"
    r1, r2 = LearnedRouter(p), LearnedRouter(p)
    r1.observe("routine", "claude", True, None)
    r2.observe("routine", "codex", True, None)
    arms = json.loads(p.read_text(encoding="utf-8"))["arms"]
    assert set(arms) == {"routine|claude", "routine|codex"}


def test_router_mode_change_keeps_arms_learned_elsewhere(tmp_path: Path):
    p = tmp_path / "router.json"
    shell, host = LearnedRouter(p), LearnedRouter(p)
    host.observe("routine", "claude", True, None)
    shell.set_mode("learned")
    assert "routine|claude" in json.loads(p.read_text(encoding="utf-8"))["arms"]


def test_fail_streaks_from_two_processes_both_count(tmp_path: Path):
    p = tmp_path / "streaks.json"
    f1, f2 = FailStreaks(p), FailStreaks(p)
    f1.note("lane-a", True)
    f2.note("lane-b", True)
    assert json.loads(p.read_text(encoding="utf-8")) == {"lane-a": 1, "lane-b": 1}
