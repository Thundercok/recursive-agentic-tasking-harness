"""/cost backfill rewrites runlog.jsonl; a run logged while it works must not be lost."""
from __future__ import annotations

import json
import threading
import time

from rat import cost_backfill
from rat.runlog import RunLogEntry, append_entry, read_entries


def _setup(tmp_path):
    log = tmp_path / "runlog.jsonl"
    raw = tmp_path / "raw.json"
    raw.write_text(json.dumps({"stdout": json.dumps(
        {"type": "result", "model_usage_since_last_result": {"m": {"costUSD": 0.5}}})}))

    def entry(tid: str) -> RunLogEntry:
        return RunLogEntry(task_id=tid, agent="claude_code", version="1", budget={}, tokens=1, seconds=1.0,
                           verdict="ok", raw_log_paths=[str(raw)])

    append_entry(log, entry("old-run"))
    return log, entry


def test_run_logged_while_raw_logs_are_read_survives(tmp_path, monkeypatch) -> None:
    log, entry = _setup(tmp_path)
    orig = cost_backfill.raw_cost

    def slow_raw_cost(p):
        append_entry(log, entry("live-run"))
        return orig(p)

    monkeypatch.setattr(cost_backfill, "raw_cost", slow_raw_cost)
    assert cost_backfill.backfill(log) == {"filled": 1, "no_cost_in_raw": 0}
    rows = {r.task_id: r for r in read_entries(log)}
    assert set(rows) == {"old-run", "live-run"}
    assert rows["old-run"].cost_usd == 0.5


def test_run_waiting_on_the_lock_during_the_rewrite_survives(tmp_path, monkeypatch) -> None:
    log, entry = _setup(tmp_path)
    orig_replace = cost_backfill.os.replace
    writer = threading.Thread(target=lambda: append_entry(log, entry("waiting-run")))

    def replace_while_a_writer_waits(src, dst):
        writer.start()  # opens the old file and blocks on the lock backfill holds
        time.sleep(0.3)
        orig_replace(src, dst)

    monkeypatch.setattr(cost_backfill.os, "replace", replace_while_a_writer_waits)
    cost_backfill.backfill(log)
    writer.join(5)
    assert not writer.is_alive()
    assert {r.task_id for r in read_entries(log)} == {"old-run", "waiting-run"}
