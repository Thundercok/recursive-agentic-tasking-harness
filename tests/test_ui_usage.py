"""tools/ui_usage.py: the control-room success measures, from the input history and the run log."""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import ui_usage  # noqa: E402


def _history(tmp_path: Path, rows: list[tuple[str, str]]) -> Path:
    p = tmp_path / "hist"
    p.write_text("".join(f"\n# {ts}.000000\n+{text}\n" for ts, text in rows))
    return p


def test_counts_from_a_tiny_history(tmp_path):
    hist = _history(tmp_path, [
        ("2026-12-03 10:00:00", "/c"),
        ("2026-12-03 10:00:05", "/log"),
        ("2026-12-03 11:00:00", "fix the login"),
        ("2026-12-03 11:00:09", "/log 3"),
        ("2026-12-04 09:00:00", "/agent opus"),
        ("2026-12-04 09:10:00", "/log"),
        ("2026-12-04 09:20:00", "/reload force"),
    ])
    runlog = tmp_path / "runlog.jsonl"
    runlog.write_text("")
    out = ui_usage.summarize(hist, runlog, since="2026-12-03")
    assert out["days"] == 2
    assert out["per_day"]["/log"] == 1.5
    assert out["per_day"]["/agent"] == 0.5
    assert out["per_day"]["/reload force"] == 0.5
    assert out["per_day"]["/reload"] == 0.5  # /reload force counts as a /reload too
    assert out["before_log"]["/c"] == 1
    assert out["before_log"]["<prompt>"] == 1
    assert out["before_log"]["/agent"] == 1


def test_since_drops_older_inputs(tmp_path):
    hist = _history(tmp_path, [("2026-12-01 10:00:00", "/log"), ("2026-12-05 10:00:00", "/log")])
    runlog = tmp_path / "runlog.jsonl"
    runlog.write_text("")
    out = ui_usage.summarize(hist, runlog, since="2026-12-05")
    assert out["counts"]["/log"] == 1


def test_killed_runs_right_after_a_reload(tmp_path):
    hist = _history(tmp_path, [("2026-12-03 10:00:00", "/reload")])
    t_reload = datetime.fromisoformat("2026-12-03 10:00:00").astimezone()
    rows = [
        {"timestamp": t_reload.isoformat(), "verdict": "rejected", "reject_reason": "rejected: agent was killed (SIGKILL)"},
        {"timestamp": t_reload.replace(hour=12).isoformat(), "verdict": "rejected",
         "reject_reason": "rejected: agent was killed (SIGKILL)"},
        {"timestamp": t_reload.isoformat(), "verdict": "verified", "reject_reason": ""},
    ]
    runlog = tmp_path / "runlog.jsonl"
    runlog.write_text("".join(json.dumps(r) + "\n" for r in rows))
    out = ui_usage.summarize(hist, runlog, since="2026-12-03")
    assert out["killed"] == 2
    assert out["killed_by_reload"] == 1
