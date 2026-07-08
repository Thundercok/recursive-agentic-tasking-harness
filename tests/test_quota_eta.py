"""Quota run-out time: recent samples of a pool's remaining % give a pace, and the pace a time left."""
from __future__ import annotations

from agent_p_core.config import WakeupConfig
from agent_p_core.store import WorkspaceStore

T0 = 1_000_000.0


def _store(tmp_path) -> WorkspaceStore:
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path))


def test_eta_from_two_samples(tmp_path) -> None:
    s = _store(tmp_path)
    s.record_quota_sample("agy-gemini", h5=80, d7=50, now=T0)
    s.record_quota_sample("agy-gemini", h5=70, d7=49, now=T0 + 600)
    assert s.quota_eta("agy-gemini", now=T0 + 600) == 4200  # 10% per 10 min, 70% left


def test_eta_starts_over_after_a_reset(tmp_path) -> None:
    s = _store(tmp_path)
    for dt, h5 in ((0, 80), (600, 10), (1200, 95), (1800, 90)):
        s.record_quota_sample("claude", h5=h5, d7=40, now=T0 + dt)
    assert s.quota_eta("claude", now=T0 + 1800) == 10800  # only the 95 → 90 drop counts


def test_no_eta_without_a_measurable_drop(tmp_path) -> None:
    s = _store(tmp_path)
    s.record_quota_sample("claude", h5=50, d7=50, now=T0)
    assert s.quota_eta("claude", now=T0) is None  # one sample
    s.record_quota_sample("claude", h5=50, d7=50, now=T0 + 900)
    assert s.quota_eta("claude", now=T0 + 900) is None  # no drop
    s.record_quota_sample("claude", h5=49, d7=50, now=T0 + 930)
    s2 = _store(tmp_path / "b")
    s2.record_quota_sample("claude", h5=60, d7=50, now=T0)
    s2.record_quota_sample("claude", h5=55, d7=50, now=T0 + 60)
    assert s2.quota_eta("claude", now=T0 + 60) is None  # under 2 minutes of data


def test_old_samples_are_ignored(tmp_path) -> None:
    s = _store(tmp_path)
    s.record_quota_sample("claude", h5=90, d7=50, now=T0)
    s.record_quota_sample("claude", h5=60, d7=50, now=T0 + 7200)
    assert s.quota_eta("claude", now=T0 + 7200) is None  # the first sample is older than the window


def test_repeated_values_are_stored_once(tmp_path) -> None:
    s = _store(tmp_path)
    s.record_quota_sample("claude", h5=50, d7=50, now=T0)
    s.record_quota_sample("claude", h5=50, d7=50, now=T0 + 30)
    assert len(s.quota_samples("claude")) == 1


def test_dock_shows_run_out_time(tmp_path, monkeypatch) -> None:
    from agent_p_core.engine import WakeupEngine
    from agent_p_core.ui import dock

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path))
    monkeypatch.setattr(dock, "_pool_quota", lambda _e, _p: (50.0, 30.0, True))
    monkeypatch.setattr(eng.store, "quota_eta", lambda _p, now=None: 4200)
    assert "out in ~1h10m" in dock._dock_quota_row(eng, active="claude")
    monkeypatch.setattr(eng.store, "quota_eta", lambda _p, now=None: None)
    assert "out in" not in dock._dock_quota_row(eng, active="claude")
