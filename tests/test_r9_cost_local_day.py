"""/cost groups spend by the user's own calendar day, not the UTC date."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from rat.cost_report import summarize
from rat.runlog import RunLogEntry


def _row(ts: str, usd: float) -> RunLogEntry:
    return RunLogEntry("t", "claude", "1", {}, 10, 1.0, "verified", [], timestamp=ts, model="sonnet", cost_usd=usd)


def test_run_at_6am_utc_plus_7_counts_today():
    hcm = timezone(timedelta(hours=7))
    rows = [_row("2026-12-15T23:30:00+00:00", 1.0)]  # 06:30 on the 16th in UTC+7
    s = summarize(rows, 1, now=datetime(2026, 12, 16, 3, 0, tzinfo=timezone.utc), tz=hcm)
    assert s["by_day"] == {"2026-12-16": {"sonnet": 1.0}} and s["runs"] == 1
