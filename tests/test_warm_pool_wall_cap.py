"""A warm agy turn killed at its wall limit is a cap stop, like a cold one."""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.warm_pool import WarmProcessPool

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake agy is a POSIX script")

STALL_AGY = """#!{py}
import sys, time
for line in sys.stdin:
    time.sleep(3600)
"""


def test_warm_turn_at_wall_limit_is_a_cap_stop(tmp_path: Path, monkeypatch):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    agy = bin_dir / "agy"
    agy.write_text(STALL_AGY.format(py=sys.executable))
    agy.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    wd = tmp_path / "wd"
    wd.mkdir()
    pool = WarmProcessPool()
    try:
        res, _ = pool.run_turn("p:c", "agy", "agy-claude", wd, None, None, "build", True, None, "hi", Budget(max_seconds=1))
        assert res.stopped_reason == "turn_cap"
        assert "1s" in res.stopped_detail
    finally:
        pool.close_all()
