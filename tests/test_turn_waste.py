"""tools/turn_waste.py: how often RAT cut a run off, and what those runs cost."""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

TOOL = Path(__file__).parent.parent / "tools/turn_waste.py"


def _tool():
    spec = importlib.util.spec_from_file_location("turn_waste", TOOL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _row(chat="p:c", reason="", cost=None, source="", tokens=1000, agent="claude_code"):
    return {"agent": agent, "chat_key": chat, "reject_reason": reason, "cost_usd": cost, "cost_source": source, "tokens": tokens}


CAP = "stopped by turn_cap: max_model_calls"
CHAT = [_row(reason=CAP), _row(reason=CAP), _row(cost=0.10, source="provider"), _row(cost=0.20, source="estimated")]


def test_counts_cap_stops_and_what_they_cost():
    got = _tool().count(CHAT)
    assert got == {"turns": 4, "cap_stops": 2, "cap_again": 1, "unpriced_claude": 2, "priced_usd": 0.10, "estimated_usd": 0.20}


def test_a_cap_stop_is_again_only_after_one_in_the_same_chat():
    rows = [_row("p:a", CAP), _row("p:b", CAP), _row("p:a"), _row("p:a", CAP)]
    assert _tool().count(rows)["cap_again"] == 0


def test_a_run_that_used_no_tokens_or_was_not_claude_misses_no_price():
    assert _tool().count([_row(tokens=None), _row(tokens=0), _row(agent="agy-gemini")])["unpriced_claude"] == 0


def test_prints_one_line_per_number_for_all_logs_together(tmp_path):
    a, b = tmp_path / "a.jsonl", tmp_path / "b.jsonl"
    a.write_text("\n".join(json.dumps(r) for r in CHAT[:2]) + "\n{broken\n")
    b.write_text("\n".join(json.dumps(r) for r in CHAT[2:]) + "\n")
    out = subprocess.run([sys.executable, str(TOOL), str(a), str(b)], capture_output=True, text=True, check=True).stdout
    lines = dict(line.split() for line in out.splitlines())
    assert lines == {"turns": "4", "cap_stops": "2", "cap_again": "1", "unpriced_claude": "2", "priced_usd": "0.10", "estimated_usd": "0.20"}
