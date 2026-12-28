"""Turns left per usage limit, from past readings and the turns in the run log; and a chat's own two measures."""
from __future__ import annotations

import json
from dataclasses import replace
from datetime import datetime, timezone

from rat.config import WakeupConfig
from rat.health import evaluate_chat_health
from rat.store import SessionTurn, WorkspaceStore
from rat.turns_left import cost_per_turn, turns_left

T0 = 1_800_000_000.0


def _setup(tmp_path, *, h5_used: float, d7_used: float, turns: int = 12, drop_h5: float = 24, drop_d7: float = 3,
           reset_in: float = 3600):
    """`turns` Claude turns, one a minute, that together took `drop_h5` % of the 5h window and `drop_d7` % of the week."""
    cfg = WakeupConfig(state_dir=tmp_path)
    store = WorkspaceStore(cfg)
    now = T0 + 60 * turns + 1
    store.record_quota_sample("claude", h5=100 - h5_used + drop_h5, d7=100 - d7_used + drop_d7, now=T0)
    rows = [{
        "task_id": f"t{i}", "turn_id": f"t{i}", "agent": "claude_code", "version": "", "budget": {}, "tokens": 1,
        "seconds": 1.0, "verdict": "verified", "raw_log_paths": [], "model": "sonnet", "cost_usd": 0.5,
        "timestamp": datetime.fromtimestamp(T0 + 60 * (i + 1), timezone.utc).isoformat(),
    } for i in range(turns)]
    cfg.runlog_file.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")
    cfg.claude_limits_file.write_text(json.dumps({
        "five_hour_used": h5_used, "seven_day_used": d7_used, "updated_at": now - 5,
        "five_hour_resets_at": now + reset_in, "seven_day_resets_at": now + 10 * reset_in,
    }), encoding="utf-8")
    return store, cfg, now


def _claude(rows: list[dict]) -> dict:
    return next(r for r in rows if r["pool"] == "claude")


def test_turns_left_come_from_what_past_turns_took(tmp_path, monkeypatch) -> None:
    store, cfg, now = _setup(tmp_path, h5_used=60, d7_used=20)
    monkeypatch.setattr("time.time", lambda: now)
    row = _claude(turns_left(store, cfg, now))
    assert (row["nowTurns"], row["nowPct"]) == (20, 40)  # 24% over 12 turns = 2% each, 40% left
    assert row["weekTurns"] == 320  # 0.25% each, 80% left
    assert row["refillAt"] == round(now + 3600)
    assert row["paidUsd"] == 0


def test_a_nearly_empty_week_cuts_the_five_hours_short(tmp_path, monkeypatch) -> None:
    store, cfg, now = _setup(tmp_path, h5_used=30, d7_used=98)
    monkeypatch.setattr("time.time", lambda: now)
    row = _claude(turns_left(store, cfg, now))
    assert (row["nowTurns"], row["weekTurns"], row["nowPct"]) == (8, 8, 16)  # 8 of the 50 turns a full window holds
    assert row["refillAt"] == round(now + 36000)  # the week's reset is the one that helps


def test_an_empty_window_means_no_turns_and_no_money_yet(tmp_path, monkeypatch) -> None:
    store, cfg, now = _setup(tmp_path, h5_used=100, d7_used=20)
    monkeypatch.setattr("time.time", lambda: now)
    row = _claude(turns_left(store, cfg, now))
    assert (row["nowTurns"], row["nowPct"], row["status"], row["paidUsd"]) == (0, 0, "blocked", 0)


def test_only_runs_past_the_limit_count_as_paid(tmp_path, monkeypatch) -> None:
    store, cfg, now = _setup(tmp_path, h5_used=100, d7_used=20)
    store.record_quota_sample("claude", h5=0, d7=80, now=T0 + 600.5)  # empty after the tenth turn
    monkeypatch.setattr("time.time", lambda: now)
    assert _claude(turns_left(store, cfg, now))["paidUsd"] == 1.0  # turns 11 and 12, $0.50 each


def test_too_few_turns_give_a_percentage_but_no_estimate(tmp_path, monkeypatch) -> None:
    store, cfg, now = _setup(tmp_path, h5_used=60, d7_used=20, turns=5)
    monkeypatch.setattr("time.time", lambda: now)
    row = _claude(turns_left(store, cfg, now))
    assert (row["nowTurns"], row["weekTurns"], row["nowPct"]) == (None, None, 40)


def test_nothing_measured_is_unsynced(tmp_path) -> None:
    cfg = WakeupConfig(state_dir=tmp_path)
    row = _claude(turns_left(WorkspaceStore(cfg), cfg))
    assert (row["status"], row["nowPct"], row["nowTurns"], row["refillAt"]) == ("unsynced", None, None, None)


def test_being_on_track_is_apart_from_the_room_left() -> None:
    def turn(prompt: str, verdict: str = "verified", ctx: int = 10_000) -> SessionTurn:
        return replace(SessionTurn.make("claude_code", prompt, "Done.", verdict), context_tokens=ctx)

    full = evaluate_chat_health([turn("a"), turn("b", ctx=190_000)], 200_000)
    assert (round(full.remaining_pct), full.on_track_pct) == (5, 100)
    stuck = evaluate_chat_health([turn("a"), turn("still wrong"), turn("still broken")], 200_000)
    assert round(stuck.remaining_pct) == 95
    assert stuck.on_track_pct < 40


def test_resets_and_long_gaps_are_not_spending() -> None:
    ends = [float(i) for i in range(1, 41)]
    assert cost_per_turn([[0, 50, 9], [20, 30, 9]], ends, 1) == 1.0
    assert cost_per_turn([[0, 10, 9], [20, 95, 9]], ends, 1) is None  # rose: the window reset
    assert cost_per_turn([[0, 90, 9], [7200, 30, 9]], ends, 1) is None  # two hours apart
    assert cost_per_turn([[0, 50, 9], [20, 50, 9]], ends, 1) is None  # no measurable drop


def test_one_jump_from_outside_rat_does_not_set_the_price() -> None:
    samples = [[float(t), 90.0 - t, 9.0] for t in range(15)]  # 1% a turn
    samples.append([15.0, samples[-1][1] - 30, 9.0])  # one turn while something else spent 29%
    assert cost_per_turn(samples, [float(i) for i in range(1, 16)], 1) == 1.0
