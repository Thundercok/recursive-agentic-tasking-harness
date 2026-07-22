"""An agy run stopped before its `result` (turn cap) still reports the tokens its model calls burned, so quota counts it."""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from rat.adapters.agy import AgyAdapter
from rat.adapters.base import Budget
from rat.warm_pool import WarmProcessPool

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake agy is a POSIX script")

# Every model call reports 40,500 uncached tokens; a 120k cap stops the run after the third, before `result`.
STEP = '{{"event": "step_update", "step_update": {{"step_type": "agent_response", "usage": {{"input_tokens": 40000, "output_tokens": 500}}, "text_delta": "."}}}}'
FAKE_AGY = """#!{py}
import sys, json, time
if "--version" in sys.argv:
    print("agy 1.0"); sys.exit(0)
if "--input-format" in sys.argv:
    sys.stdin.readline()
for i in range(50):
    print('""" + STEP + """', flush=True)
    time.sleep(0.02)
print(json.dumps({{"event": "result", "result": {{"response": "done", "usage": {{"total_tokens": 2025000}}}}}}), flush=True)
"""


def _fake(tmp_path: Path, monkeypatch) -> Path:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    agy = bin_dir / "agy"
    agy.write_text(FAKE_AGY.format(py=sys.executable))
    agy.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    wd = tmp_path / "wd"
    wd.mkdir()
    return wd


def test_cold_capped_run_reports_tokens(tmp_path: Path, monkeypatch):
    wd = _fake(tmp_path, monkeypatch)
    res = AgyAdapter(model="gemini-4-neon-medium").run(
        "go", wd, Budget(max_seconds=30, turn_token_cap=120_000), on_delta=lambda _d: None
    )
    assert res.stopped_reason == "turn_cap"
    assert res.tokens == 3 * 40_500


def test_warm_capped_run_reports_tokens(tmp_path: Path, monkeypatch):
    wd = _fake(tmp_path, monkeypatch)
    pool = WarmProcessPool()
    try:
        res, _ = pool.run_turn("p:c", "agy", "agy-gemini", wd, "gemini-4-neon-medium", None, "build", True, None, "go",
                               Budget(max_seconds=30, turn_token_cap=120_000))
    finally:
        pool.close_all()
    assert res.stopped_reason == "turn_cap"
    assert res.tokens == 3 * 40_500


# Raw total_tokens (150k) exceeds a 120k cap, while billable tokens (5k + 0.1 * 145k = 19.5k/step, 39k total) stay under it.
CACHED_FAKE_AGY = """#!{py}
import sys, json
if "--version" in sys.argv:
    print("agy 1.0"); sys.exit(0)
if "--input-format" in sys.argv:
    sys.stdin.readline()
for _ in range(2):
    print(json.dumps({{"event": "step_update", "step_update": {{"step_type": "agent_response", "usage": {{"input_tokens": 4500, "output_tokens": 500, "cache_read_input_tokens": 145000, "total_tokens": 150000}}, "text_delta": "."}}}}), flush=True)
print(json.dumps({{"event": "result", "result": {{"response": "done", "usage": {{"total_tokens": 300000, "cache_read_input_tokens": 290000}}}}}}), flush=True)
"""


def _fake_cached(tmp_path: Path, monkeypatch) -> Path:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    agy = bin_dir / "agy"
    agy.write_text(CACHED_FAKE_AGY.format(py=sys.executable))
    agy.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    wd = tmp_path / "wd"
    wd.mkdir()
    return wd


def test_cold_cached_reads_do_not_trip_turn_cap(tmp_path: Path, monkeypatch):
    wd = _fake_cached(tmp_path, monkeypatch)
    res = AgyAdapter(model="gemini-4-neon-medium").run(
        "go", wd, Budget(max_seconds=30, turn_token_cap=120_000), on_delta=lambda _d: None
    )
    assert res.stopped_reason == ""
    assert res.exit_code == 0
    assert res.reported_claims == ["done"]


def test_warm_cached_reads_do_not_trip_turn_cap(tmp_path: Path, monkeypatch):
    wd = _fake_cached(tmp_path, monkeypatch)
    pool = WarmProcessPool()
    try:
        res, _ = pool.run_turn("p:c", "agy", "agy-gemini", wd, "gemini-4-neon-medium", None, "build", True, None, "go",
                               Budget(max_seconds=30, turn_token_cap=120_000))
    finally:
        pool.close_all()
    assert res.stopped_reason == ""
    assert res.exit_code == 0
    assert res.reported_claims == ["done"]
