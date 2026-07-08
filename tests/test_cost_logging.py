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
