"""The Web Desk drawer's cost line (GET /api/rat/cli-state) sums the run log; it read a store method that does not exist,
so it always said 0 calls. The route's script is cut out of the TypeScript and run as the server runs it."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from rat.config import load_config
from rat.runlog import RunLogEntry, append_entry
from tests.test_tree_desk_answer_race import route_script

ROOT = Path(__file__).resolve().parents[1]
CLI_STATE = ("server/ratDiagnosticsChatCliRoutes.ts", "app.get('/api/rat/cli-state'")


def test_the_cost_line_counts_the_runs_in_the_log(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    cfg = load_config()
    for tokens, cost in ((1000, 0.5), (2000, 0.25)):
        append_entry(cfg.runlog_file, RunLogEntry(task_id="t", agent="claude", version="cli", budget={}, tokens=tokens,
                                                  seconds=1.0, verdict="verified", raw_log_paths=[], cost_usd=cost))
    env = dict(os.environ, RAT_STATE_DIR=str(tmp_path / "state"), PYTHONPATH=str(ROOT))
    out = subprocess.run([sys.executable, "-c", route_script(*CLI_STATE)], capture_output=True, text=True, env=env,
                         cwd=str(ROOT), timeout=60)
    assert out.returncode == 0, out.stderr
    got = json.loads(out.stdout.strip().splitlines()[-1])["costSummary"]
    assert got == {"totalCalls": 2, "totalTokens": 3000, "estimatedUsd": 0.75}


def test_the_cost_command_counts_the_runs_in_the_log(tmp_path: Path, monkeypatch):
    """`/cost` in the Desk (cli-action "cost") read the same missing store method and failed: the Desk said the backend
    was offline."""
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    cfg = load_config()
    for tokens, cost in ((1000, 0.5), (2000, 0.25)):
        append_entry(cfg.runlog_file, RunLogEntry(task_id="t", agent="claude", version="cli", budget={}, tokens=tokens,
                                                  seconds=1.0, verdict="verified", raw_log_paths=[], cost_usd=cost))
    env = dict(os.environ, RAT_STATE_DIR=str(tmp_path / "state"), PYTHONPATH=str(ROOT), RAT_ORDER="ollama")
    out = subprocess.run([sys.executable, "-c", route_script("server/ratDiagnosticsChatCliRoutes.ts",
                                                             "app.post('/api/rat/cli-action'")],
                         input=json.dumps({"action": "cost"}), capture_output=True, text=True, env=env, cwd=str(ROOT),
                         timeout=60)
    assert out.returncode == 0, out.stderr
    got = json.loads(out.stdout.strip().splitlines()[-1])
    assert got["summary"] == "Recent calls: 2 · Tokens: 3,000 · Est cost: $0.7500", got
