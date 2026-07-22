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


def _write_transcript(brain, conv_id: str, model: str, tokens: int) -> None:
    tr = brain / conv_id / ".system_generated" / "logs" / "transcript.jsonl"
    tr.parent.mkdir(parents=True, exist_ok=True)
    tr.write_text(json.dumps({"type": "PLANNER_RESPONSE", "model": model, "input_tokens": tokens}) + "\n")


def test_rat_conversation_is_not_double_counted_with_transcript_scan(tmp_path, monkeypatch):
    brain = tmp_path / "antigravity-cli" / "brain"
    brain.mkdir(parents=True)
    monkeypatch.setenv("RAT_ANTIGRAVITY_BRAIN_DIRS", str(brain))
    st = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state")).store
    st.write_agy_limit("agy-gemini", 80, 90)
    tpp_7d = st.read_agy_limits()["agy-gemini"]["tokens_per_pct_7d"]

    # RAT runs an agy turn on conv-rat (10% of week), which also writes a transcript under antigravity-cli/brain.
    _write_transcript(brain, "conv-rat", "gemini-4-neon-medium", 10 * tpp_7d)
    st.record_agy_usage("agy-gemini", 10 * tpp_7d, conversation_id="conv-rat")
    # Meanwhile an external IDE/CLI session burns 5% of week on a different conversation id.
    _write_transcript(brain, "conv-ext", "gemini-4-neon-medium", 5 * tpp_7d)
    st._ide_scan_memo = None

    d7, _ = st.effective_agy_quota("agy-gemini")
    # 80% - 10% (RAT) - 5% (external) = 65%, NOT 55% (double-counted RAT).
    assert d7 is not None and abs(d7 - 65.0) < 0.1, d7


def test_calibration_and_rollover_do_not_double_count_rat_conversation(tmp_path, monkeypatch):
    brain = tmp_path / "antigravity-cli" / "brain"
    brain.mkdir(parents=True)
    monkeypatch.setenv("RAT_ANTIGRAVITY_BRAIN_DIRS", str(brain))
    st = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state")).store
    st.write_agy_limit("agy-gemini", 80, 90, five_hour_resets_at=int(time.time()) + 3600)

    # RAT spends 10M on conv-rat; transcript holds the same 10M. Calibration learns 1M/%, not 2M/%.
    _write_transcript(brain, "conv-rat", "gemini-4-neon-medium", 10_000_000)
    st.record_agy_usage("agy-gemini", 10_000_000, conversation_id="conv-rat")
    st.write_agy_limit("agy-gemini", 70, 80, five_hour_resets_at=int(time.time()) - 1)
    tpp_7d = st.read_agy_limits()["agy-gemini"]["tokens_per_pct_7d"]
    assert abs(tpp_7d - 1_000_000) < 1_000, tpp_7d

    # After 5h rollover, a new RAT turn on conv-rat2 (5M = 5% of week) is counted once, not folded + added.
    _write_transcript(brain, "conv-rat2", "gemini-4-neon-medium", 5_000_000)
    st.record_agy_usage("agy-gemini", 5_000_000, conversation_id="conv-rat2")
    st._ide_scan_memo = None
    d7, h5 = st.effective_agy_quota("agy-gemini")
    assert d7 is not None and abs(d7 - 65.0) < 0.1, d7
    assert h5 is not None and h5 < 100.0, h5
