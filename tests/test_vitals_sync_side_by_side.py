"""The usage Sync button asks agy and Claude side by side: it waits for the slower probe, not for both in turn, and
answers exactly what it answered when it asked them one after the other."""
from __future__ import annotations

import contextlib
import io
import json
import time

import rat.agy_usage as agy_usage
from rat.desk.status import post_rat_vitals_sync


def _run(monkeypatch, tmp_path, agy, claude):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.setattr(agy_usage, "sync_to_store", agy)
    monkeypatch.setattr(agy_usage, "sync_claude_to_store", claude)
    buf = io.StringIO()
    t = time.perf_counter()
    with contextlib.redirect_stdout(buf):
        post_rat_vitals_sync({})
    return time.perf_counter() - t, json.loads(buf.getvalue())


def test_the_two_probes_run_side_by_side(monkeypatch, tmp_path):
    def agy(store, timeout):
        assert timeout == 20.0
        time.sleep(0.8)
        return {"agy-gemini": (48, 6), "agy-claude": (0, 0)}

    def claude(store, timeout):
        assert timeout == 30.0
        time.sleep(0.8)
        return (80.0, 68.0)

    took, out = _run(monkeypatch, tmp_path, agy, claude)
    assert out["synced"] == {"agy-gemini": [48, 6], "agy-claude": [0, 0], "claude": [80.0, 68.0]}
    assert list(out["synced"]) == ["agy-gemini", "agy-claude", "claude"]  # agy's lanes first, as before
    assert out["syncError"] is None and out["available"] is True
    assert took < 1.4, f"{took:.2f} s: the probes ran one after the other"


def test_each_probe_still_reports_its_own_error(monkeypatch, tmp_path):
    def agy(store, timeout):
        raise FileNotFoundError(2, "No such file or directory", "agy")

    def claude(store, timeout):
        raise TimeoutError()

    _, out = _run(monkeypatch, tmp_path, agy, claude)
    assert out["synced"] == {}
    assert out["syncError"] == {"agy": "[Errno 2] No such file or directory: 'agy'", "claude": "TimeoutError"}
    assert list(out["syncError"]) == ["agy", "claude"]
