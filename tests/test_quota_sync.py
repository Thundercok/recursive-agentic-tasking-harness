"""Quota sync regressions: every Antigravity surface is scanned, and stale Claude snapshots expire."""
from __future__ import annotations

import json
import time
from pathlib import Path

from agent_p_core.quota_store import _antigravity_brain_roots, read_claude_limits_file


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
    monkeypatch.delenv("AGENT_P_ANTIGRAVITY_BRAIN_DIRS", raising=False)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    names = {p.parent.name for p in _antigravity_brain_roots()}
    assert names == {"antigravity", "antigravity-cli", "antigravity-ide"}


def test_brain_roots_env_override(tmp_path: Path, monkeypatch) -> None:
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir()
    monkeypatch.setenv("AGENT_P_ANTIGRAVITY_BRAIN_DIRS", f"{a}:{b}")
    assert _antigravity_brain_roots() == [a]  # nonexistent dirs are skipped


def test_write_claude_limit_roundtrip(tmp_path: Path) -> None:
    from agent_p_core.config import WakeupConfig
    from agent_p_core.store import WorkspaceStore

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path))
    store.write_claude_limit(86, 68)
    assert store.read_claude_limits() == (68.0, 86.0)

    # Updating 7d without 5h preserves the fresh 5h reading.
    store.write_claude_limit(80)
    assert store.read_claude_limits() == (68.0, 80.0)


def _rate_limit_event(h5: float, d7: float, h5_reset: int, d7_reset: int) -> dict:
    """Shape Claude Code 2.1.x emits on stream-json (utilization is a 0..1 fraction)."""
    return {
        "type": "rate_limit_event",
        "rate_limit_info": {
            "status": "allowed",
            "rateLimitType": "five_hour",
            "unifiedWindows": {
                "five_hour": {"utilization": h5, "resetsAt": h5_reset, "status": "allowed"},
                "seven_day": {"utilization": d7, "resetsAt": d7_reset, "status": "allowed"},
            },
        },
    }


def test_claude_usage_from_new_rate_limit_event() -> None:
    from agent_p_core.quota_store import claude_usage_from_event

    snap = claude_usage_from_event(_rate_limit_event(0.06, 0.14, 111, 222))
    assert snap == {
        "five_hour_used": 6.0,
        "seven_day_used": 14.0,
        "five_hour_resets_at": 111,
        "seven_day_resets_at": 222,
    }


def test_claude_usage_from_legacy_rate_limits() -> None:
    from agent_p_core.quota_store import claude_usage_from_event

    legacy = {"rate_limits": {"five_hour": {"used_percentage": 32}, "seven_day": {"used_percentage": 20}}}
    assert claude_usage_from_event(legacy) == {"five_hour_used": 32.0, "seven_day_used": 20.0}
    assert claude_usage_from_event({"type": "result"}) is None


def test_reader_resets_windows_at_exact_reset_time(tmp_path: Path) -> None:
    from agent_p_core.quota_store import save_claude_usage_file

    p = tmp_path / "claude_limits.json"
    now = int(time.time())
    # 5h window already reset, week still running: 5h shows full, 7d keeps its reading.
    save_claude_usage_file(p, {"five_hour_used": 90.0, "seven_day_used": 40.0,
                               "five_hour_resets_at": now - 10, "seven_day_resets_at": now + 3600})
    assert read_claude_limits_file(p) == (100.0, 60.0)
    # Week reset too: both windows start over instead of showing a stale 40% used.
    save_claude_usage_file(p, {"seven_day_resets_at": now - 5})
    assert read_claude_limits_file(p) == (100.0, 100.0)


def test_save_merges_missing_window(tmp_path: Path) -> None:
    from agent_p_core.quota_store import save_claude_usage_file

    p = tmp_path / "claude_limits.json"
    save_claude_usage_file(p, {"five_hour_used": 10.0, "seven_day_used": 30.0})
    save_claude_usage_file(p, {"five_hour_used": 20.0})
    assert read_claude_limits_file(p) == (80.0, 70.0)


def test_sync_claude_to_store_reads_stream_event(tmp_path: Path, monkeypatch) -> None:
    import types
    from agent_p_core import agy_usage
    from agent_p_core.config import WakeupConfig
    from agent_p_core.store import WorkspaceStore

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path))
    monkeypatch.setattr(agy_usage.shutil, "which", lambda name: "/opt/homebrew/bin/claude")
    far = int(time.time()) + 86400
    lines = "\n".join([
        json.dumps({"type": "system", "subtype": "init"}),
        json.dumps(_rate_limit_event(0.12, 0.14, far, far)),
        json.dumps({"type": "result", "subtype": "success"}),
    ])
    seen: dict = {}

    def fake_run(cmd, **kw):
        seen["cmd"] = cmd
        return types.SimpleNamespace(returncode=0, stdout=lines, stderr="")

    monkeypatch.setattr(agy_usage.subprocess, "run", fake_run)
    assert agy_usage.sync_claude_to_store(store) == (86.0, 88.0)
    assert "stream-json" in seen["cmd"]
    assert store.read_claude_limits() == (88.0, 86.0)


def test_sync_claude_to_store_missing_binary(tmp_path: Path, monkeypatch) -> None:
    from agent_p_core import agy_usage
    from agent_p_core.config import WakeupConfig
    from agent_p_core.store import WorkspaceStore

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path))
    monkeypatch.setattr(agy_usage.shutil, "which", lambda name: None)
    assert agy_usage.sync_claude_to_store(store) is None


def test_sync_claude_keeps_limits_when_the_probe_hits_max_turns(tmp_path: Path, monkeypatch) -> None:
    # Seen live: run inside a repo, haiku reached for a tool, hit --max-turns 1 and exited 1. The rate-limit event
    # had already arrived, but the sync threw it away and the dock kept a days-old reading.
    import types
    from agent_p_core import agy_usage
    from agent_p_core.config import WakeupConfig
    from agent_p_core.store import WorkspaceStore

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path))
    monkeypatch.setattr(agy_usage.shutil, "which", lambda name: "/opt/homebrew/bin/claude")
    far = int(time.time()) + 86400
    lines = "\n".join([
        json.dumps(_rate_limit_event(0.56, 0.21, far, far)),
        json.dumps({"type": "result", "subtype": "error_max_turns", "stop_reason": "tool_use"}),
    ])
    seen: dict = {}

    def fake_run(cmd, **kw):
        seen.update(kw)
        return types.SimpleNamespace(returncode=1, stdout=lines, stderr="")

    monkeypatch.setattr(agy_usage.subprocess, "run", fake_run)
    assert agy_usage.sync_claude_to_store(store) == (79.0, 44.0)
    # Run outside any project, so no CLAUDE.md or repo is loaded into the probe.
    assert Path(seen["cwd"]).resolve() != Path.cwd().resolve()
