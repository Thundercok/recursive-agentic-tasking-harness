import json
import time
from datetime import datetime, timezone

from agent_p_core import agy_usage
from agent_p_core.agy_usage import parse_reset_time, parse_usage
from agent_p_core.config import WakeupConfig
from agent_p_core.store import WorkspaceStore

SAMPLE = """Quota:
Gemini Models          Weekly Limit Remaining     48%       2026-12-13 11:02 +07
Gemini Models          Five Hour Limit Remaining  6%        2026-12-07 02:48 +07
Claude and GPT models  Weekly Limit Remaining     0%        2026-12-10 23:02 +07
Claude and GPT models  Five Hour Limit Remaining  disabled
"""


def _utc(*args: int) -> int:
    return int(datetime(*args, tzinfo=timezone.utc).timestamp())


def test_parse_usage_real_output():
    assert parse_usage(SAMPLE) == {
        "agy-gemini": {
            "seven_day_rem": 48,
            "five_hour_rem": 6,
            "seven_day_resets_at": _utc(2026, 12, 13, 4, 2),
            "five_hour_resets_at": _utc(2026, 12, 6, 19, 48),
        },
        "agy-claude": {
            "seven_day_rem": 0,
            "five_hour_rem": None,
            "seven_day_resets_at": _utc(2026, 12, 10, 16, 2),
            "five_hour_resets_at": None,
        },
    }


def test_parse_reset_time_offsets():
    assert parse_reset_time("2026-12-13 11:02 +07") == _utc(2026, 12, 13, 4, 2)
    assert parse_reset_time("2026-12-13 11:02 +05:30") == _utc(2026, 12, 13, 5, 32)
    assert parse_reset_time("2026-12-13 11:02 -03") == _utc(2026, 12, 13, 14, 2)
    assert parse_reset_time("  2026-12-13 11:02 +00  ") == _utc(2026, 12, 13, 11, 2)


def test_parse_reset_time_unknown_formats_are_none():
    assert parse_reset_time(None) is None
    assert parse_reset_time("") is None
    assert parse_reset_time("in 3 hours") is None
    assert parse_reset_time("2026-12-13 11:02") is None  # no offset: the time zone is unknown
    assert parse_reset_time("2026-13-40 11:02 +07") is None


def test_lines_without_reset_column_still_parse():
    text = "Gemini Models  Weekly Limit Remaining  48%\r\nGemini Models  Five Hour Limit Remaining  6%\r\n"
    assert parse_usage(text) == {
        "agy-gemini": {
            "seven_day_rem": 48,
            "five_hour_rem": 6,
            "seven_day_resets_at": None,
            "five_hour_resets_at": None,
        },
    }


def _store(tmp_path, monkeypatch) -> WorkspaceStore:
    monkeypatch.setenv("AGENT_P_ANTIGRAVITY_BRAIN_DIRS", str(tmp_path / "no-brain"))
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path))


def test_sync_stores_reset_times_and_manual_write_drops_them(tmp_path, monkeypatch):
    store = _store(tmp_path, monkeypatch)
    monkeypatch.setattr(agy_usage, "fetch_usage", lambda timeout=30.0: parse_usage(SAMPLE))
    saved = agy_usage.sync_to_store(store)
    assert saved == {"agy-gemini": (48, 6), "agy-claude": (0, 0)}
    limits = store.read_agy_limits()
    assert limits["agy-gemini"]["seven_day_resets_at"] == _utc(2026, 12, 13, 4, 2)
    assert limits["agy-gemini"]["five_hour_resets_at"] == _utc(2026, 12, 6, 19, 48)
    assert limits["agy-claude"]["seven_day_resets_at"] == _utc(2026, 12, 10, 16, 2)
    assert "five_hour_resets_at" not in limits["agy-claude"]

    store.write_agy_limit("agy-gemini", 40, 10)  # `/quota <lane> <7d%> [5h%]` has no reset times
    assert "seven_day_resets_at" not in store.read_agy_limits()["agy-gemini"]


def _write_entry(tmp_path, lane: str, **fields) -> None:
    entry = {"spent_tokens": 0, "tokens_per_pct_7d": 1_500_000, "tokens_per_pct_5h": 300_000,
             "ide_baseline": {}, **fields}
    (tmp_path / "agy_limits.json").write_text(json.dumps({lane: entry}))


def test_printed_5h_reset_overrides_the_age_rule(tmp_path, monkeypatch):
    store = _store(tmp_path, monkeypatch)
    now = int(time.time())
    # Read 6h ago, but agy said the 5h window reopens in an hour: still 6% until then.
    _write_entry(tmp_path, "agy-gemini", seven_day_rem=48, five_hour_rem=6,
                 updated_at=now - 6 * 3600, five_hour_resets_at=now + 3600)
    assert store.effective_agy_quota("agy-gemini") == (48.0, 6.0)
    # Read 10 minutes ago, and the printed reopen time has passed: the 5h window is full.
    _write_entry(tmp_path, "agy-gemini", seven_day_rem=48, five_hour_rem=6,
                 updated_at=now - 600, five_hour_resets_at=now - 60)
    assert store.effective_agy_quota("agy-gemini") == (48.0, 100.0)


def test_passed_weekly_reset_reopens_both_windows(tmp_path, monkeypatch):
    store = _store(tmp_path, monkeypatch)
    now = int(time.time())
    _write_entry(tmp_path, "agy-claude", seven_day_rem=0, five_hour_rem=0,
                 updated_at=now - 600, seven_day_resets_at=now - 60)
    assert store.effective_agy_quota("agy-claude") == (100.0, 100.0)


def test_entry_without_reset_times_keeps_the_age_rule(tmp_path, monkeypatch):
    store = _store(tmp_path, monkeypatch)
    now = int(time.time())
    _write_entry(tmp_path, "agy-gemini", seven_day_rem=48, five_hour_rem=6, updated_at=now - 6 * 3600)
    assert store.effective_agy_quota("agy-gemini") == (48.0, 100.0)
    _write_entry(tmp_path, "agy-gemini", seven_day_rem=48, five_hour_rem=6, updated_at=now - 600)
    assert store.effective_agy_quota("agy-gemini") == (48.0, 6.0)
