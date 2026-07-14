"""A warm agy turn stops at Budget.max_seconds instead of hanging on a CLI that stalls."""
from __future__ import annotations

import os
import sys
import threading
import time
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


def test_warm_turn_stops_at_max_seconds(tmp_path: Path, monkeypatch):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    agy = bin_dir / "agy"
    agy.write_text(STALL_AGY.format(py=sys.executable))
    agy.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    wd = tmp_path / "wd"
    wd.mkdir()
    pool = WarmProcessPool()
    out: dict = {}

    def go() -> None:
        t = time.monotonic()
        res, _ = pool.run_turn("p:c", "agy", "agy-claude", wd, None, None, "build", True, None, "hi", Budget(max_seconds=1))
        out["r"] = (res.exit_code, time.monotonic() - t)

    th = threading.Thread(target=go, daemon=True)
    th.start()
    th.join(10)
    try:
        assert "r" in out, "warm turn still running long after max_seconds"
        code, took = out["r"]
        assert code != 0
        assert took < 8
        assert not pool._sessions["p:c"].alive
    finally:
        pool.close_all()
