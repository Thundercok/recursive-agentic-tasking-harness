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

    result = json.dumps({"type": "result", "subtype": "success", "result": "done", "total_cost_usd": 0.0123})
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
    s = summarize(rows, 7, now=datetime(2026, 12, 15, tzinfo=timezone.utc))
    assert s["by_day"]["2026-12-15"] == {"sonnet": 1.5, "opus": 4.0}
    assert s["total"] == 7.5 and s["runs"] == 4 and s["unpriced"] == 1
    assert "$7.50" in format_report(s, 7)
    assert any(name == "/cost" for name, _ in SLASH_COMMANDS)
