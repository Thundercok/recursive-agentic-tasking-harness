"""The last rows of the run log are read from the end of the file, not by parsing every row."""
from __future__ import annotations

import json
from dataclasses import asdict

from rat import runlog
from rat.runlog import RunLogEntry, read_entries


def _row(i):
    return RunLogEntry(f"t{i}", "claude", "1", {}, 100, 1.0, "ok", [], timestamp=f"2026-12-15T00:00:{i % 60:02d}")


def _write(fp, n):
    fp.write_text("".join(json.dumps(asdict(_row(i))) + "\n" for i in range(n)), encoding="utf-8")


def test_last_rows_match_a_full_read(tmp_path):
    fp = tmp_path / "runlog.jsonl"
    _write(fp, 500)
    full = read_entries(fp)
    for last in (1, 10, 30, 499, 500, 900):
        assert read_entries(fp, last=last) == full[-last:]


def test_last_rows_do_not_read_the_whole_log(tmp_path, monkeypatch):
    fp = tmp_path / "runlog.jsonl"
    _write(fp, 20000)
    seen = []
    real = json.loads
    monkeypatch.setattr(runlog.json, "loads", lambda s, *a, **k: seen.append(1) or real(s, *a, **k))
    rows = read_entries(fp, last=30)
    assert [r.task_id for r in rows] == [f"t{i}" for i in range(19970, 20000)]
    assert len(seen) < 1000, len(seen)
