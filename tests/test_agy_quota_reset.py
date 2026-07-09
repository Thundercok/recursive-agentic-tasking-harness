"""After a window's printed reset time, spend recorded later must count against the new window."""
from __future__ import annotations

import time

from rat.config import WakeupConfig
from rat.engine import WakeupEngine


def _store(tmp_path):
    return WakeupEngine(WakeupConfig(state_dir=tmp_path / "state")).store


def test_week_reset_then_spend_lowers_quota(tmp_path):
    st = _store(tmp_path)
    now = int(time.time())
    st.write_agy_limit("agy-gemini", 0, 0, seven_day_resets_at=now - 60, five_hour_resets_at=now - 60)
    assert st.effective_agy_quota("agy-gemini") == (100.0, 100.0)
    tpp_7d = st.read_agy_limits()["agy-gemini"]["tokens_per_pct_7d"]
    st.record_agy_usage("agy-gemini", 40 * tpp_7d)
    d7, h5 = st.effective_agy_quota("agy-gemini")
    assert d7 is not None and 59.0 <= d7 <= 61.0, d7
    assert h5 is not None and h5 < 100.0
    entry = st.read_agy_limits()["agy-gemini"]
    # The next week's reset is a week after the old one, not stuck in the past.
    assert entry["seven_day_resets_at"] == now - 60 + 7 * 86400


def test_five_hour_reset_keeps_week_spend(tmp_path):
    st = _store(tmp_path)
    now = int(time.time())
    st.write_agy_limit("agy-claude", 80, 0, seven_day_resets_at=now + 3 * 86400, five_hour_resets_at=now - 10)
    e = st.read_agy_limits()["agy-claude"]
    tpp_7d, tpp_5h = e["tokens_per_pct_7d"], e["tokens_per_pct_5h"]
    st.record_agy_usage("agy-claude", 10 * tpp_5h)
    d7, h5 = st.effective_agy_quota("agy-claude")
    assert h5 is not None and 89.0 <= h5 <= 91.0, h5
    expect_7d = 80.0 - (10 * tpp_5h) / tpp_7d
    assert d7 is not None and abs(d7 - expect_7d) < 0.5, (d7, expect_7d)


def test_before_reset_nothing_changes(tmp_path):
    st = _store(tmp_path)
    now = int(time.time())
    st.write_agy_limit("agy-gemini", 50, 50, seven_day_resets_at=now + 86400, five_hour_resets_at=now + 3600)
    tpp_7d = st.read_agy_limits()["agy-gemini"]["tokens_per_pct_7d"]
    st.record_agy_usage("agy-gemini", 10 * tpp_7d)
    d7, _ = st.effective_agy_quota("agy-gemini")
    assert d7 is not None and 39.0 <= d7 <= 41.0
