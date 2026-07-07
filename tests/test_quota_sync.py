"""Quota sync regressions: every Antigravity surface is scanned, and stale Claude snapshots expire."""
from __future__ import annotations

import json
import time
from pathlib import Path

from rat_core.store import _antigravity_brain_roots, read_claude_limits_file


def _write_limits(path: Path, h5_used: float, d7_used: float, age_s: int) -> None:
    path.write_text(
        json.dumps({"five_hour_used": h5_used, "seven_day_used": d7_used, "updated_at": int(time.time()) - age_s}),
        encoding="utf-8",
    )


def test_fresh_claude_snapshot_is_reported_as_is(tmp_path: Path) -> None:
    p = tmp_path / "claude_limits.json"
    _write_limits(p, 32, 20, age_s=60)
    assert read_claude_limits_file(p) == (68.0, 80.0)


def test_five_hour_capped_by_exhausted_week(tmp_path: Path) -> None:
    # Claude pauses the session when the week is spent, even if the 5h meter reads 0% used.
    p = tmp_path / "claude_limits.json"
    _write_limits(p, 0, 100, age_s=60)
    assert read_claude_limits_file(p) == (0.0, 0.0)


def test_five_hour_window_resets_after_five_hours(tmp_path: Path) -> None:
    p = tmp_path / "claude_limits.json"
    _write_limits(p, 90, 10, age_s=6 * 3600)
    assert read_claude_limits_file(p) == (100.0, 90.0)


def test_seven_day_snapshot_expires(tmp_path: Path) -> None:
    p = tmp_path / "claude_limits.json"
    _write_limits(p, 90, 96, age_s=8 * 86400)
    assert read_claude_limits_file(p) == (None, None)


def test_missing_or_corrupt_snapshot_is_unknown(tmp_path: Path) -> None:
    assert read_claude_limits_file(tmp_path / "nope.json") == (None, None)
    bad = tmp_path / "bad.json"
    bad.write_text("{not json", encoding="utf-8")
    assert read_claude_limits_file(bad) == (None, None)


def test_brain_roots_cover_cli_and_ide(tmp_path: Path, monkeypatch) -> None:
    for name in ("antigravity", "antigravity-cli", "antigravity-ide"):
        (tmp_path / ".gemini" / name / "brain").mkdir(parents=True)
    monkeypatch.delenv("RAT_ANTIGRAVITY_BRAIN_DIRS", raising=False)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    names = {p.parent.name for p in _antigravity_brain_roots()}
    assert names == {"antigravity", "antigravity-cli", "antigravity-ide"}


def test_brain_roots_env_override(tmp_path: Path, monkeypatch) -> None:
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir()
    monkeypatch.setenv("RAT_ANTIGRAVITY_BRAIN_DIRS", f"{a}:{b}")
    assert _antigravity_brain_roots() == [a]  # nonexistent dirs are skipped
