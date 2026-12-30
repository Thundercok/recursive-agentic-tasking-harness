"""The Web Desk's dollar cap (drawer "Save cap", `/budget <usd>` → POST /api/rat/cli-action, action "budget").

The route set `state.budget_usd`, but WakeupState had no such field: save_state dropped it, the next read said
"unlimited", and nothing ever checked it. The cap is now saved with the state, and a primary turn is refused once
the run log's dollars since the cap was set reach it, as the per-chat token budget refuses one.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from rat.budget_guard import BudgetExceededError, usd_cap_reason, usd_spent_since
from rat.config import load_config
from rat.runlog import RunLogEntry, append_entry
from rat.store import WorkspaceStore
from rat.turn_plan import check_budget

from tests.test_tree_desk_answer_race import route_script

ROOT = Path(__file__).resolve().parents[1]
CLI_ACTION = ("server/ratDiagnosticsChatCliRoutes.ts", "app.post('/api/rat/cli-action'")
CLI_STATE = ("server/ratDiagnosticsChatCliRoutes.ts", "app.get('/api/rat/cli-state'")


def _action(state: Path, payload: dict) -> dict:
    env = dict(os.environ, RAT_STATE_DIR=str(state), PYTHONPATH=str(ROOT), PYTHONIOENCODING="utf-8")
    out = subprocess.run([sys.executable, "-c", route_script(*CLI_ACTION)], input=json.dumps(payload),
                         capture_output=True, text=True, env=env, cwd=str(ROOT), timeout=60)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout.strip().splitlines()[-1])


def _row(cfg, cost: float | None, at: datetime) -> None:
    append_entry(cfg.runlog_file, RunLogEntry(task_id="t", agent="claude_code", version="cli", budget={}, tokens=10,
                                              seconds=1.0, verdict="verified", raw_log_paths=[], cost_usd=cost,
                                              timestamp=at.isoformat()))


def test_the_cap_set_in_the_desk_reads_back(tmp_path: Path):
    state = tmp_path / "state"
    set_ = _action(state, {"action": "budget", "value": 5})
    assert set_["ok"] is True and set_["budgetUsd"] == 5.0
    got = _action(state, {"action": "budget"})
    assert got["budgetUsd"] == 5.0, got
    assert "unlimited" not in got["summary"]


def test_zero_clears_the_cap(tmp_path: Path):
    state = tmp_path / "state"
    _action(state, {"action": "budget", "value": 5})
    _action(state, {"action": "budget", "value": 0})
    assert _action(state, {"action": "budget"})["budgetUsd"] is None


def test_the_cap_survives_save_state_and_another_process_writing(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    a, b = WorkspaceStore(load_config()), WorkspaceStore(load_config())
    sa, sb = a.load_state(), b.load_state()
    sa.budget_usd, sa.budget_usd_since = 3.5, "2026-12-30T00:00:00+00:00"
    a.save_state(sa)
    sb.lean_mode = False  # another process saves a different field afterwards
    b.save_state(sb)
    fresh = WorkspaceStore(load_config()).load_state()
    assert fresh.budget_usd == 3.5 and fresh.budget_usd_since == "2026-12-30T00:00:00+00:00"
    assert fresh.lean_mode is False


def test_spend_counts_only_runs_since_the_cap_was_set(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    cfg = load_config()
    now = datetime.now(timezone.utc)
    _row(cfg, 9.0, now - timedelta(days=2))  # before the cap: not counted
    _row(cfg, 0.75, now - timedelta(minutes=5))
    _row(cfg, None, now - timedelta(minutes=4))  # a lane with no price: counts 0
    _row(cfg, 0.5, now - timedelta(minutes=3))
    since = (now - timedelta(hours=1)).isoformat()
    assert usd_spent_since(cfg.runlog_file, since) == pytest.approx(1.25)
    _row(cfg, 0.25, now)  # read again after the log grew: only the new row is added
    assert usd_spent_since(cfg.runlog_file, since) == pytest.approx(1.5)


def _store_with_cap(tmp_path: Path, monkeypatch, cap: float, spent: float):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    cfg = load_config()
    store = WorkspaceStore(cfg)
    st = store.load_state()
    now = datetime.now(timezone.utc)
    st.budget_usd, st.budget_usd_since = cap, (now - timedelta(hours=1)).isoformat()
    store.save_state(st)
    _row(cfg, spent, now - timedelta(minutes=1))
    return store, st, tmp_path / "proj"


def test_a_turn_is_refused_once_the_cap_is_spent(tmp_path: Path, monkeypatch):
    store, st, proj = _store_with_cap(tmp_path, monkeypatch, cap=1.0, spent=1.0)
    proj.mkdir()
    assert "$1.00 / $1.00" in usd_cap_reason(store, st)
    with pytest.raises(BudgetExceededError, match=r"spending cap reached \(\$1\.00 / \$1\.00"):
        check_budget(store, proj, "c1", None, "hi", None, None, bypass_budget=False, lean=False, role="primary",
                     state=st)


def test_below_the_cap_or_bypassed_the_turn_runs(tmp_path: Path, monkeypatch):
    store, st, proj = _store_with_cap(tmp_path, monkeypatch, cap=2.0, spent=1.0)
    proj.mkdir()
    assert usd_cap_reason(store, st) == ""
    check_budget(store, proj, "c1", None, "hi", None, None, bypass_budget=False, lean=False, role="primary", state=st)
    st.budget_usd = 0.5
    check_budget(store, proj, "c1", None, "hi", None, None, bypass_budget=True, lean=False, role="primary", state=st)


def test_the_drawer_shows_what_was_spent_against_the_cap(tmp_path: Path, monkeypatch):
    state = tmp_path / "state"
    _action(state, {"action": "budget", "value": 4})
    monkeypatch.setenv("RAT_STATE_DIR", str(state))
    _row(load_config(), 1.5, datetime.now(timezone.utc) + timedelta(seconds=1))
    assert _action(state, {"action": "budget"})["spentUsd"] == pytest.approx(1.5)
    env = dict(os.environ, RAT_STATE_DIR=str(state), PYTHONPATH=str(ROOT))
    out = subprocess.run([sys.executable, "-c", route_script(*CLI_STATE)], capture_output=True, text=True, env=env,
                         cwd=str(ROOT), timeout=60)
    got = json.loads(out.stdout.strip().splitlines()[-1])
    assert got["budgetUsd"] == 4.0 and got["budgetSpentUsd"] == pytest.approx(1.5)
