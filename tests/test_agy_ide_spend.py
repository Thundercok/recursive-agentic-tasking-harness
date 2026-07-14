"""Tokens spent in the Antigravity IDE count against the agy quota: across a 5h rollover and in calibration."""
from __future__ import annotations

import json
import time

from rat.config import WakeupConfig
from rat.engine import WakeupEngine


def _setup(tmp_path, monkeypatch):
    brain = tmp_path / "brain"
    monkeypatch.setenv("RAT_ANTIGRAVITY_BRAIN_DIRS", str(brain))
    tr = brain / "s1" / ".system_generated" / "logs" / "transcript.jsonl"
    tr.parent.mkdir(parents=True)
    st = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state")).store

    def ide(tokens: int) -> None:
        tr.write_text(json.dumps({"type": "PLANNER_RESPONSE", "model": "claude-sonnet", "input_tokens": tokens}) + "\n")
        st._ide_scan_memo = None

    return st, ide


def test_five_hour_rollover_keeps_ide_spend_in_week(tmp_path, monkeypatch):
    st, ide = _setup(tmp_path, monkeypatch)
    ide(1)
    st.write_agy_limit("agy-claude", 80, 90, five_hour_resets_at=int(time.time()) + 3600)
    tpp_7d = st.read_agy_limits()["agy-claude"]["tokens_per_pct_7d"]
    ide(1 + 10 * tpp_7d)  # 10% of the week burnt in the IDE
    before, _ = st.effective_agy_quota("agy-claude")
    assert before is not None and abs(before - 70.0) < 0.1, before
    data = json.loads(st.cfg.agy_limits_file.read_text())
    data["agy-claude"]["five_hour_resets_at"] = int(time.time()) - 1
    st.cfg.agy_limits_file.write_text(json.dumps(data))
    st.record_agy_usage("agy-claude", 1)  # any RAT turn rolls the window
    st._ide_scan_memo = None
    after, h5 = st.effective_agy_quota("agy-claude")
    assert after is not None and abs(after - 70.0) < 0.1, after
    assert h5 is not None and h5 > 99.0




def test_calibration_counts_ide_spend(tmp_path, monkeypatch):
    st, ide = _setup(tmp_path, monkeypatch)
    ide(1)
    st.write_agy_limit("agy-claude", 80, 90)
    st.record_agy_usage("agy-claude", 100_000)
    ide(1 + 15_000_000)
    st.write_agy_limit("agy-claude", 70, 90)  # 10% gone for 15.1M tokens
    tpp_7d = st.read_agy_limits()["agy-claude"]["tokens_per_pct_7d"]
    assert abs(tpp_7d - 1_510_000) < 1_000, tpp_7d
