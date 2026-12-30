"""The Web Desk drawer's cost line (GET /api/rat/cli-state) sums the run log; it read a store method that does not exist,
so it always said 0 calls. The route's function (rat/desk/chat_cli.py) is run as the server runs it."""
from __future__ import annotations

from pathlib import Path

from rat.config import load_config
from rat.runlog import RunLogEntry, append_entry
from tests.desk_call import desk_json

CLI_STATE = "chat_cli.get_rat_cli_state"


def test_the_cost_line_counts_the_runs_in_the_log(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    cfg = load_config()
    for tokens, cost in ((1000, 0.5), (2000, 0.25)):
        append_entry(cfg.runlog_file, RunLogEntry(task_id="t", agent="claude", version="cli", budget={}, tokens=tokens,
                                                  seconds=1.0, verdict="verified", raw_log_paths=[], cost_usd=cost))
    got = desk_json(CLI_STATE, state=tmp_path / "state")["costSummary"]
    assert got == {"totalCalls": 2, "totalTokens": 3000, "estimatedUsd": 0.75}


def test_the_cost_command_counts_the_runs_in_the_log(tmp_path: Path, monkeypatch):
    """`/cost` in the Desk (cli-action "cost") read the same missing store method and failed: the Desk said the backend
    was offline."""
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    cfg = load_config()
    for tokens, cost in ((1000, 0.5), (2000, 0.25)):
        append_entry(cfg.runlog_file, RunLogEntry(task_id="t", agent="claude", version="cli", budget={}, tokens=tokens,
                                                  seconds=1.0, verdict="verified", raw_log_paths=[], cost_usd=cost))
    got = desk_json("chat_cli.post_rat_cli_action", {"action": "cost"}, state=tmp_path / "state",
                    env={"RAT_ORDER": "ollama"})
    assert got["summary"] == "Recent calls: 2 · Tokens: 3,000 · Est cost: $0.7500", got
