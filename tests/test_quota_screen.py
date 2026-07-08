"""The quota screen: reopen times, recovery time for blocked pools, and the rendered summary."""
from __future__ import annotations

import json
import re
import time

from agent_p_core.config import WakeupConfig
from agent_p_core.quota_screen import build_quota_report, fmt_duration, render_quota_screen
from agent_p_core.store import WorkspaceStore

T0 = int(time.time())  # whole seconds, and near the real clock the quota readers compare against
_ANSI = re.compile(r"\x1b\[[0-9;]*m")


def _cfg(tmp_path) -> WakeupConfig:
    return WakeupConfig(state_dir=tmp_path)


def _report(tmp_path, now: float = T0):
    store = WorkspaceStore(_cfg(tmp_path))
    return build_quota_report(store, _cfg(tmp_path), now=now)


def _write_claude(tmp_path, **fields) -> None:
    (tmp_path / "claude_limits.json").write_text(json.dumps({"updated_at": int(T0), **fields}))


def _pool(report, name):
    return next(p for p in report if p.pool == name)


def test_fmt_duration() -> None:
    assert fmt_duration(None) == "?"
    assert fmt_duration(20) == "<1m"
    assert fmt_duration(42 * 60) == "42m"
    assert fmt_duration(2 * 3600 + 600) == "2h10m"
    assert fmt_duration(3 * 3600) == "3h"
    assert fmt_duration(3 * 86400 + 4 * 3600) == "3d 4h"


def test_claude_blocked_by_5h_recovers_at_stamped_reset(tmp_path) -> None:
    _write_claude(tmp_path, five_hour_used=100.0, seven_day_used=40.0,
                  five_hour_resets_at=int(T0 + 2 * 3600 + 600))
    p = _pool(_report(tmp_path), "claude")
    assert p.status == "blocked"
    assert p.h5_rem == 0.0
    assert p.recover_in == 2 * 3600 + 600
    assert p.h5_reset_exact


def test_weekly_block_recovers_at_weekly_reset_not_5h(tmp_path) -> None:
    _write_claude(tmp_path, five_hour_used=10.0, seven_day_used=100.0,
                  five_hour_resets_at=int(T0 + 1800), seven_day_resets_at=int(T0 + 3 * 86400))
    p = _pool(_report(tmp_path), "claude")
    assert p.status == "blocked"
    assert p.recover_in == 3 * 86400


def test_weekly_block_without_stamp_has_unknown_recovery(tmp_path) -> None:
    _write_claude(tmp_path, five_hour_used=10.0, seven_day_used=100.0)
    p = _pool(_report(tmp_path), "claude")
    assert p.status == "blocked"
    assert p.recover_in is None


def test_antigravity_5h_reopen_is_estimated_from_reading_age(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("AGENT_P_ANTIGRAVITY_BRAIN_DIRS", str(tmp_path / "no-brain"))
    (tmp_path / "agy_limits.json").write_text(json.dumps({
        "agy-gemini": {"seven_day_rem": 60, "five_hour_rem": 0, "spent_tokens": 0,
                       "tokens_per_pct_7d": 1_500_000, "tokens_per_pct_5h": 300_000,
                       "ide_baseline": {}, "updated_at": int(T0 - 3600)},
    }))
    p = _pool(_report(tmp_path), "agy-gemini")
    assert p.status == "blocked"
    assert p.h5_reset_exact is False
    assert p.recover_in == 4 * 3600  # 5h window, read an hour ago


def test_antigravity_uses_printed_reopen_times(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("AGENT_P_ANTIGRAVITY_BRAIN_DIRS", str(tmp_path / "no-brain"))
    (tmp_path / "agy_limits.json").write_text(json.dumps({
        "agy-claude": {"seven_day_rem": 0, "five_hour_rem": 0, "spent_tokens": 0,
                       "tokens_per_pct_7d": 1_500_000, "tokens_per_pct_5h": 300_000,
                       "ide_baseline": {}, "updated_at": int(T0 - 600),
                       "seven_day_resets_at": int(T0 + 2 * 86400 + 3 * 3600)},
        "agy-gemini": {"seven_day_rem": 48, "five_hour_rem": 6, "spent_tokens": 0,
                       "tokens_per_pct_7d": 1_500_000, "tokens_per_pct_5h": 300_000,
                       "ide_baseline": {}, "updated_at": int(T0 - 600),
                       "seven_day_resets_at": int(T0 + 86400), "five_hour_resets_at": int(T0 + 42 * 60)},
    }))
    report = _report(tmp_path)
    blocked = _pool(report, "agy-claude")
    assert blocked.status == "blocked"
    assert blocked.recover_in == 2 * 86400 + 3 * 3600  # the week gates it, and agy printed when it reopens
    low = _pool(report, "agy-gemini")
    assert low.d7_reset_in == 86400
    assert low.h5_reset_in == 42 * 60
    assert low.h5_reset_exact
    text = _ANSI.sub("", render_quota_screen(report))
    assert "Blocked: agy-claude back in 2d 3h" in text
    assert "reopens in 42m" in text
    assert "reopens in 1d" in text


def test_antigravity_uses_printed_reopen_times(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("AGENT_P_ANTIGRAVITY_BRAIN_DIRS", str(tmp_path / "no-brain"))
    (tmp_path / "agy_limits.json").write_text(json.dumps({
        "agy-claude": {"seven_day_rem": 0, "five_hour_rem": 0, "spent_tokens": 0,
                       "tokens_per_pct_7d": 1_500_000, "tokens_per_pct_5h": 300_000,
                       "ide_baseline": {}, "updated_at": int(T0 - 600),
                       "seven_day_resets_at": int(T0 + 2 * 86400 + 3 * 3600)},
        "agy-gemini": {"seven_day_rem": 48, "five_hour_rem": 6, "spent_tokens": 0,
                       "tokens_per_pct_7d": 1_500_000, "tokens_per_pct_5h": 300_000,
                       "ide_baseline": {}, "updated_at": int(T0 - 600),
                       "seven_day_resets_at": int(T0 + 86400), "five_hour_resets_at": int(T0 + 42 * 60)},
    }))
    report = _report(tmp_path)
    blocked = _pool(report, "agy-claude")
    assert blocked.status == "blocked"
    assert blocked.recover_in == 2 * 86400 + 3 * 3600  # the week gates it, and agy printed when it reopens
    low = _pool(report, "agy-gemini")
    assert low.d7_reset_in == 86400
    assert low.h5_reset_in == 42 * 60
    assert low.h5_reset_exact
    text = _ANSI.sub("", render_quota_screen(report))
    assert "Blocked: agy-claude back in 2d 3h" in text
    assert "reopens in 42m" in text
    assert "reopens in 1d" in text


def test_unsynced_pool_and_ok_summary(tmp_path) -> None:
    report = _report(tmp_path)
    assert all(p.status == "unsynced" for p in report)
    text = _ANSI.sub("", render_quota_screen(report))
    assert "Not synced:" in text
    assert "/quota sync" in text


def test_render_names_blocked_pool_and_recovery(tmp_path) -> None:
    _write_claude(tmp_path, five_hour_used=100.0, seven_day_used=40.0,
                  five_hour_resets_at=int(T0 + 2 * 3600 + 600))
    report = _report(tmp_path)
    text = _ANSI.sub("", render_quota_screen(report))
    assert "Blocked: claude back in 2h10m" in text
    assert "recovers in 2h10m" in text
    assert "lanes: claude" in text


def test_pace_is_shown_for_low_pool_with_drop(tmp_path) -> None:
    store = WorkspaceStore(_cfg(tmp_path))
    store.record_quota_sample("claude", h5=70, d7=50, now=T0 - 1200)
    _write_claude(tmp_path, five_hour_used=40.0, seven_day_used=50.0)
    report = build_quota_report(store, _cfg(tmp_path), now=T0)
    p = _pool(report, "claude")
    assert p.eta_s is not None
    assert p.status == "ok"
