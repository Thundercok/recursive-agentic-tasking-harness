from dataclasses import asdict, replace
from pathlib import Path

from rat.runlog import RunLogEntry, append_entry, read_entries


def _entry(**kw) -> RunLogEntry:
    return RunLogEntry(task_id="t", agent="claude_code", version="", budget={}, tokens=10, seconds=1.0,
                       verdict="verified", raw_log_paths=[], **kw)


def test_cost_usd_round_trips_and_old_rows_load(tmp_path: Path) -> None:
    log = tmp_path / "runlog.jsonl"
    append_entry(log, _entry(cost_usd=0.42))
    append_entry(log, _entry())
    old = asdict(_entry())
    old.pop("cost_usd")
    with log.open("a") as f:                     # a row written before the field existed
        import json
        f.write(json.dumps(old) + "\n")
    got = [e.cost_usd for e in read_entries(log)]
    assert got == [0.42, None, None]


def test_claude_stream_result_cost_is_read(tmp_path: Path) -> None:
    import json
    import sys

    from rat.adapters import ClaudeCodeAdapter
    from rat.adapters.base import Budget

    result = json.dumps({"type": "result", "subtype": "success", "result": "done", "total_cost_usd": 9.9,
                         "model_usage_since_last_result": {"claude-sonnet-5-5": {"costUSD": 0.0123}}})
    exe = tmp_path / "claude"
    exe.write_text(f"#!{sys.executable}\nimport sys\n"
                   "if '--version' in sys.argv:\n    print('fake 1.0'); sys.exit(0)\n"
                   f"print({result!r}, flush=True)\n")
    exe.chmod(0o755)
    res = ClaudeCodeAdapter(binary=str(exe)).run("hi", tmp_path, Budget(max_seconds=10), on_delta=lambda _d: None)
    assert res.cost_usd == 0.0123


def test_cost_report_sums_by_day_and_model() -> None:
    from datetime import datetime, timezone

    from rat.commands.table import SLASH_COMMANDS
    from rat.cost_report import format_report, summarize

    def e(ts, model, usd):
        return _entry(timestamp=ts, model=model, cost_usd=usd)

    rows = [e("2026-12-15T01:00:00+00:00", "sonnet", 1.0), e("2026-12-15T02:00:00+00:00", "sonnet", 0.5),
            e("2026-12-15T03:00:00+00:00", "opus", 4.0), e("2026-12-14T03:00:00+00:00", "sonnet", 2.0),
            e("2026-12-01T03:00:00+00:00", "opus", 99.0),      # outside the window
            e("2026-12-15T04:00:00+00:00", "sonnet", None)]    # no dollar figure
    s = summarize(rows, 7, now=datetime(2026, 12, 15, tzinfo=timezone.utc), tz=timezone.utc)
    assert s["by_day"]["2026-12-15"] == {"sonnet": 1.5, "opus": 4.0}
    assert s["total"] == 7.5 and s["runs"] == 4 and s["unpriced"] == 1
    assert "$7.50" in format_report(s, 7)
    assert any(name == "/cost" for name, _ in SLASH_COMMANDS)


def test_backfill_fills_claude_rows_from_raw_logs_and_is_idempotent(tmp_path: Path) -> None:
    import json

    from rat.cost_backfill import backfill

    raw = tmp_path / "raw.json"
    ev = {"type": "result", "total_cost_usd": 40.0, "model_usage_since_last_result": {"m": {"costUSD": 0.25}}}
    raw.write_text(json.dumps({"stdout": json.dumps(ev) + "\n"}))      # cumulative total must be ignored
    log = tmp_path / "runlog.jsonl"
    append_entry(log, _entry(timestamp="2026-12-09T00:00:00+00:00"))
    rows = [json.loads(x) for x in log.read_text().splitlines()]
    rows[0]["raw_log_paths"] = [str(raw)]
    rows.append({**rows[0], "agent": "agy-gemini"})            # not Claude: left alone
    log.write_text("\n".join(json.dumps(r) for r in rows) + "\n")
    assert backfill(log) == {"filled": 1, "no_cost_in_raw": 0}
    assert [e.cost_usd for e in read_entries(log)] == [0.25, None]
    assert log.with_suffix(".jsonl.bak").exists()
    assert backfill(log) == {"filled": 0, "no_cost_in_raw": 0}


def test_unpinned_claude_defaults_to_sonnet(monkeypatch) -> None:
    from rat.engine import claude_default_model

    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_MODEL", raising=False)
    assert claude_default_model() == "sonnet"
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", "cli")
    assert claude_default_model() is None
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", "opus")
    assert claude_default_model() == "opus"


def test_result_cost_is_per_run_not_cumulative() -> None:
    from rat.cost_backfill import result_cost
    ev = {"total_cost_usd": 9.0,
          "model_usage_since_last_result": {"a": {"costUSD": 0.25}, "b": {"costUSD": 0.5}}}
    assert result_cost(ev) == 0.75                      # sums models, ignores the cumulative total
    assert result_cost({"total_cost_usd": 9.0}) is None  # cumulative alone is not trusted
    assert result_cost({"model_usage_since_last_result": {"a": {"costUSD": "x"}}}) is None


def test_sane_cost_drops_implausible_values(monkeypatch) -> None:
    from rat.cost_backfill import sane_cost
    assert sane_cost(0.42) == 0.42 and sane_cost(None) is None
    assert sane_cost(-1.0) is None and sane_cost(float("nan")) is None
    assert sane_cost(26.0) is None
    monkeypatch.setenv("RAT_MAX_RUN_COST_USD", "0")      # 0 disables the ceiling
    assert sane_cost(500.0) == 500.0
    monkeypatch.setenv("RAT_MAX_RUN_COST_USD", "1")
    assert sane_cost(2.0) is None


def test_price_table_longest_key_wins_and_bad_entries_skipped(tmp_path: Path) -> None:
    from rat.pricing import estimate_cost, load_prices

    f = tmp_path / "prices.json"
    f.write_text('{"gemini": 0.5, "gemini-4-neon-low": 0.1, "bad": "x", "neg": -1, "flag": true}')
    p = load_prices(f)
    assert set(p) == {"gemini", "gemini-4-neon-low"}
    assert estimate_cost(p, "gemini-4-neon-low", "agy-gemini", 2_000_000) == 0.2
    assert estimate_cost(p, "gemini-4-neon-high", "agy-gemini", 1_000_000) == 0.5
    assert estimate_cost(p, "", "agy-gemini", 1_000_000) == 0.5          # falls back to the lane name
    assert estimate_cost(p, "sonnet", "agy-claude", 1_000_000) is None   # no key matches
    assert estimate_cost(p, "gemini", "agy-gemini", None) is None
    assert load_prices(tmp_path / "missing.json") == {}


def test_lane_tier_report_groups_and_marks_unpriced() -> None:
    from datetime import datetime, timezone

    from rat.cost_report import format_lane_tier, summarize_lane_tier

    now = datetime(2026, 12, 15, tzinfo=timezone.utc)
    ts = "2026-12-15T01:00:00+00:00"
    rows = [_entry(timestamp=ts, task_tier="light", cost_usd=1.0, billable_tokens=4), _entry(timestamp=ts, task_tier="light", cost_usd=0.5),
            _entry(timestamp=ts, task_tier="complex"), _entry(timestamp=ts),
            _entry(timestamp="2026-11-01T00:00:00+00:00", task_tier="light", cost_usd=99.0)]  # outside window
    s = summarize_lane_tier(rows, 7, now=now, tz=timezone.utc)
    assert s[("claude_code", "light")] == {"runs": 2, "tokens": 20, "usd": 1.5, "unpriced": 0, "billable": 4, "billable_runs": 1}
    assert s[("claude_code", "complex")]["unpriced"] == 1 and s[("claude_code", "?")]["runs"] == 1
    out = format_lane_tier(s, 7, {"claude_code": 2})
    assert "2.0%+" in out  # 4 billable / 2 per % = 2.0%, partial: one of two light rows has no billable count
    assert "n/a" in out and "$" not in out  # the complex and ? rows have no billable tokens at all
    assert "n/a" in format_lane_tier(s, 7)


def test_pinned_turn_logs_a_tier_without_changing_the_caps_tier() -> None:
    from types import SimpleNamespace

    from rat import turn_plan

    decision = SimpleNamespace(runtimes=[], triaged_local=False, reason="pinned", task_tier="")
    base = dict(agent="agy-gemini", full_prompt="p", workdir=Path("."), model=None, use_worktree=False, conv_id=None,
                decision=decision, tc=SimpleNamespace(base_ctx=0, rotation_saved_tokens=0), ladder_plan=None,
                ctx_decision=None, turn_id="t", role="primary", mode="build", effort=None, state=SimpleNamespace(),
                warm_key="k", default_timeout=60.0)
    meta = turn_plan.build_exec_kwargs(**base, user_prompt="what is a mutex?")["call_meta"]
    assert meta["task_tier"] == "" and meta["logged_tier"] in ("light", "routine", "complex")
    ladder = SimpleNamespace(tier="complex", reason="r", cap_tokens=1, max_model_calls=1)
    assert turn_plan.build_exec_kwargs(**{**base, "ladder_plan": ladder})["call_meta"]["logged_tier"] == "complex"


def test_lane_report_shows_5h_and_7d_windows_with_reset_times() -> None:
    from types import SimpleNamespace

    from rat.cost_report import format_lane_tier, lane_windows

    now = 1_000_000.0
    limits = {"agy-claude": {"five_hour_rem": 70, "five_hour_resets_at": now + 3600, "seven_day_rem": 90,
                             "seven_day_resets_at": now + 86400},
              "agy-gemini": {"five_hour_rem": 50, "updated_at": now - 3600}}  # no printed reset: reading time + 5h
    quota = {"agy-claude": (88.0, 65.0), "agy-gemini": (4.0, 50.0)}
    store = SimpleNamespace(read_agy_limits=lambda: limits, effective_agy_quota=lambda lane: quota[lane])
    w = lane_windows(store, now=now)
    assert w["agy-claude"]["h5_used"] == 35.0 and w["agy-claude"]["d7_used"] == 12.0
    assert w["agy-gemini"]["h5_reset"] == now - 3600 + 5 * 3600 and w["agy-gemini"]["d7_reset"] is None
    out = format_lane_tier({("agy-claude", "light"): {"runs": 1, "tokens": 5, "usd": 0.0, "unpriced": 1}}, 7, windows=w, now=now)
    assert "5h 35% used, resets" in out and "7d 12% used, resets" in out
    assert "agy-gemini" in out and "7d 96% used" in out


def test_burn_report_ranks_conversations_by_share() -> None:
    from rat.cost_report import format_burn, top_burners

    p = "/b/{}/.system_generated/logs/transcript.jsonl"
    s = top_burners({"gemini": {p.format("aaa"): 900, p.format("bbb"): 100}, "claude": {}}, n=1)
    assert s["gemini"]["top"] == [("aaa", 900)] and s["gemini"]["convs"] == 2
    out = format_burn(s)
    assert "aaa" in out and "90.0%" in out and "claude: no conversations" in out


def test_claude_share_and_window_in_lane_report(tmp_path: Path) -> None:
    import json
    from datetime import datetime, timezone
    from types import SimpleNamespace

    from rat.cost_report import claude_window, format_lane_tier, summarize_claude_share, summarize_lane_tier

    now_dt = datetime(2026, 12, 18, tzinfo=timezone.utc)
    now_ts = now_dt.timestamp()
    ts = "2026-12-18T00:00:00+00:00"
    rows = [
        _entry(timestamp=ts, model="opus", cost_usd=3.0),
        _entry(timestamp=ts, model="sonnet", cost_usd=1.0),
        RunLogEntry(task_id="g", agent="agy-gemini", version="", budget={}, tokens=1000, seconds=1.0,
                    verdict="verified", raw_log_paths=[], timestamp=ts, model="g", billable_tokens=200),
    ]
    share = summarize_claude_share(rows, 7, now=now_dt, tz=timezone.utc)
    assert share["opus"]["share"] == 0.75 and share["sonnet"]["share"] == 0.25

    cl_file = tmp_path / "claude_limits.json"
    cl_file.write_text(json.dumps({"five_hour_resets_at": now_ts + 3600, "seven_day_resets_at": now_ts - 10}))
    store = SimpleNamespace(read_claude_limits=lambda: (21.0, 60.0), cfg=SimpleNamespace(claude_limits_file=cl_file))
    cw = claude_window(store, now=now_ts)
    assert cw["claude_code"]["h5_used"] == 79.0 and cw["claude_code"]["d7_used"] == 40.0
    assert cw["claude_code"]["h5_reset"] == now_ts + 3600 and cw["claude_code"]["d7_reset"] is None

    s = summarize_lane_tier(rows, 7, now=now_dt, tz=timezone.utc)
    out = format_lane_tier(s, 7, windows=cw, now=now_ts, claude_share=share)
    assert "  claude       ?" in out and "claude burn by model" in out and "claude_code" not in out and "$" not in out
    assert "opus 75% (1 runs) | sonnet 25% (1 runs)" in out
    assert "5h 79% used, resets" in out and "7d 40% used" in out


def test_cmd_cost_lanes_wires_claude_share_and_window(tmp_path: Path, capsys) -> None:
    import json
    from datetime import datetime, timezone
    from types import SimpleNamespace

    from rat.commands.cmd_routing import _cmd_cost
    from rat.runlog import append_entry

    now_ts = datetime.now(timezone.utc).timestamp()
    runlog = tmp_path / "runlog.jsonl"
    append_entry(runlog, _entry(timestamp=datetime.now(timezone.utc).isoformat(), model="opus", cost_usd=2.0))
    cl_file = tmp_path / "claude_limits.json"
    cl_file.write_text(json.dumps({"five_hour_resets_at": now_ts + 3600}))
    store = SimpleNamespace(
        read_agy_limits=lambda: {},
        read_claude_limits=lambda: (80.0, 90.0),
        cfg=SimpleNamespace(claude_limits_file=cl_file),
    )
    ctx = SimpleNamespace(engine=SimpleNamespace(cfg=SimpleNamespace(runlog_file=runlog), store=store))
    _cmd_cost("/cost lanes 7", ctx)
    out = capsys.readouterr().out
    assert "opus 100% (1 runs)" in out
    assert "5h 20% used" in out and "7d 10% used" in out
    assert "$" not in out


# ── a run RAT stopped reports no dollars: its cost is estimated from the priced runs of its model ──

RATE = 0.000001  # dollars per weight


def _priced(times: float = 1.0, model: str = "sonnet", source: str = "provider") -> RunLogEntry:
    """A run of weight 32*100 + 100*50 + 40*200 + 1*3800 = 20,000."""
    return _entry(model=model, cost_usd=20_000 * RATE * times, cost_source=source, input_tokens=100, output_tokens=50,
                  cache_write_tokens=200, cache_read_tokens=3_800, timestamp="2026-12-31T00:00:00+00:00")


def _stopped():
    from rat.adapters.base import TokenSplit

    return TokenSplit(input=5_000, output=2_000, cache_write=10_000, cache_read=240_000)  # weight 1,000,000


def test_a_stopped_run_costs_what_the_models_priced_runs_cost_by_weight() -> None:
    import pytest

    from rat.pricing import estimate_from_split

    assert estimate_from_split(_stopped(), "sonnet", [_priced()] * 5) == pytest.approx(1.0)
    # the median: one run far off changes nothing
    assert estimate_from_split(_stopped(), "sonnet", [_priced()] * 4 + [_priced(10)]) == pytest.approx(1.0)


def test_no_cost_is_made_up_from_too_little() -> None:
    from rat.adapters.base import TokenSplit
    from rat.pricing import estimate_from_split

    assert estimate_from_split(_stopped(), "sonnet", [_priced()] * 4) is None
    assert estimate_from_split(_stopped(), "sonnet", [_priced(model="haiku")] * 9) is None
    for source in ("estimated", "table"):  # a guess is no ground for the next one
        assert estimate_from_split(_stopped(), "sonnet", [_priced()] * 4 + [_priced(source=source)] * 5) is None
    assert estimate_from_split(_stopped(), "sonnet", [_priced()] * 4 + [_entry(model="sonnet", cost_usd=1.0)] * 5) is None  # no split
    assert estimate_from_split(TokenSplit(), "sonnet", [_priced()] * 5) is None  # it never reached the model


def test_the_run_log_gets_the_estimate_and_keeps_the_clis_own_price(tmp_path: Path) -> None:
    import pytest

    from rat.adapters.base import AgentResult, Budget
    from rat.config import WakeupConfig
    from rat.store import WorkspaceStore
    from rat.turn_log import log_agent_call
    from rat.verifier import VerificationReport

    cfg = WakeupConfig(state_dir=tmp_path / "state")
    cfg.raw_dir.mkdir(parents=True)
    for _ in range(5):
        append_entry(cfg.runlog_file, _priced())

    def log(**result) -> RunLogEntry:
        res = AgentResult(stdout="", stderr="", exit_code=1, diff="", agent_name="claude_code", tokens=10, token_split=_stopped(), **result)
        log_agent_call(cfg, WorkspaceStore(cfg), task_id="t", agent="claude", prompt="p", workdir=tmp_path, res=res,
                       verdict=VerificationReport("rejected", []), resp_text="", budget=Budget(), eff_model="sonnet", meta={})
        return read_entries(cfg.runlog_file)[-1]

    stopped = log(stopped_reason="turn_cap")
    assert stopped.cost_usd == pytest.approx(1.0) and stopped.cost_source == "estimated"
    billed = log(cost_usd=0.42)
    assert (billed.cost_usd, billed.cost_source) == (0.42, "provider")


def test_the_cost_report_says_what_is_estimated() -> None:
    from datetime import datetime, timezone

    from rat.cost_report import format_report, summarize

    now = datetime(2026, 12, 15, tzinfo=timezone.utc)
    at = {"timestamp": "2026-12-15T01:00:00+00:00", "model": "sonnet"}
    billed = _entry(**at, cost_usd=1.0, cost_source="provider")
    guessed = _entry(**at, cost_usd=0.5, cost_source="estimated")
    line = "of which $0.50 estimated: runs RAT stopped, which report no price"
    out = format_report(summarize([billed, guessed], 7, now=now, tz=timezone.utc), 7)
    assert "$1.50" in out and line in out
    assert "estimated" not in format_report(summarize([billed], 7, now=now, tz=timezone.utc), 7)


def test_rows_logged_before_claudes_output_tokens_were_fixed_are_not_used_for_an_estimate() -> None:
    """Before 721087e a Claude row's output_tokens was the figure a message starts with, a few tokens, so its rate per
    weight came out high, and so did the estimate of a stopped run. Nothing in such a row tells it apart but its time."""
    import pytest

    from rat.pricing import estimate_from_split

    old = [replace(_priced(3.0), timestamp="2026-12-29T23:00:00+00:00")] * 6
    old += [replace(_priced(3.0), timestamp="2026-12-30T11:00:00+07:00")]  # 04:00 UTC, before the fix
    new = [replace(_priced(), timestamp="2026-12-30T05:00:00+00:00")] * 5
    assert estimate_from_split(_stopped(), "sonnet", old + new) == pytest.approx(1.0)
    assert estimate_from_split(_stopped(), "sonnet", old) is None  # only rows with the low output: no estimate
