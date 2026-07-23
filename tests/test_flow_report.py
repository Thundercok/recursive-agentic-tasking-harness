"""tools/flow_report.py: the numbers the turn graph is judged by."""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

_SPEC = importlib.util.spec_from_file_location("flow_report", Path(__file__).parent.parent / "tools/flow_report.py")
report = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(report)


def _row(end, *steps, changed=True, tokens=100):
    return {"at": 1, "chat": "c", "end": end, "reason": "", "changed": changed, "tokens": tokens, "check_seconds": 1.0,
            "path": [{"node": n, "fact": f, "ok": True, "note": ""} for n, f in steps]}


DO, RED, GREEN, FIX = ("do", "changed"), ("check", "red"), ("check", "green"), ("fix", "changed")
ROWS = [
    _row("answered", ("do", "unchanged"), changed=False, tokens=10),
    _row("proven", DO, GREEN, ("prove", "old_fails"), tokens=100),
    _row("proven", DO, RED, FIX, GREEN, ("prove", "old_fails"), tokens=300),
    _row("failed", DO, RED, FIX, RED, FIX, RED, tokens=500),
    _row("not checked", DO, ("check", "unchecked")),
    _row("passed", DO, ("rules", "broken"), FIX, ("rules", "fine"), GREEN, ("prove", "old_passes"), tokens=200),
]


def _write(root, project, rows, tail=""):
    (root / project).mkdir()
    (root / project / "flows.log").write_text("".join(json.dumps(r) + "\n" for r in rows) + tail)


def test_report_counts_from_flow_lines(tmp_path):
    _write(tmp_path, "a", ROWS[:3], '{"half a li\n[1]\n')
    _write(tmp_path, "b", ROWS[3:])
    got = report.summarize(report.read_rows(tmp_path))
    assert (got["turns"], got["changed"], got["checked"]) == (6, 5, 4)
    assert (got["fixes"], got["fixes_green"]) == (4, 2)
    assert got["ends"] == {"answered": (1, 10), "proven": (2, 200), "failed": (1, 500), "not checked": (1, 100), "passed": (1, 200)}


def test_the_table_names_every_number(tmp_path, capsys):
    _write(tmp_path, "a", ROWS)
    report.main([str(tmp_path)])
    out = capsys.readouterr().out
    assert "4 of 5 (80%)" in out and "2 of 4 (50%)" in out and "proven" in out


def test_no_flows_yet(tmp_path, capsys):
    report.main([str(tmp_path)])
    assert "no turns" in capsys.readouterr().out


def test_the_documented_command_runs_with_no_folder(tmp_path):
    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"} | {"RAT_STATE_DIR": str(tmp_path)}
    tool = Path(__file__).parent.parent / "tools/flow_report.py"
    ran = subprocess.run([sys.executable, str(tool)], capture_output=True, text=True, env=env, cwd=tmp_path, timeout=60)
    assert ran.returncode == 0, ran.stderr
    assert f"no turns logged under {tmp_path}" in ran.stdout
