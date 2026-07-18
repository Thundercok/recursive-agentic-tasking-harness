from dataclasses import asdict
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
