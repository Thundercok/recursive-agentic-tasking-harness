"""A warm agy process that ends between turns is replaced on the next turn instead of failing every later turn."""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.warm_pool import WarmProcessPool

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake agy is a POSIX script")

ONE_SHOT_AGY = """#!{py}
import sys, json
sys.stdin.readline()
print(json.dumps({{"event": "result", "result": {{"response": "ok", "conversation_id": "c1"}}}}), flush=True)
"""


def test_dead_warm_process_is_replaced(tmp_path: Path, monkeypatch):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    agy = bin_dir / "agy"
    agy.write_text(ONE_SHOT_AGY.format(py=sys.executable))
    agy.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    wd = tmp_path / "wd"
    wd.mkdir()
    pool = WarmProcessPool()
    try:
        res, _ = pool.run_turn("p:c", "agy", "agy-claude", wd, None, None, "build", True, None, "t1", Budget())
        assert res.exit_code == 0
        proc = pool._sessions["p:c"].proc
        assert proc is not None
        proc.wait(timeout=10)  # the process ends while idle
        for n in (2, 3):
            res, _ = pool.run_turn("p:c", "agy", "agy-claude", wd, None, None, "build", True, "c1", f"t{n}", Budget())
            assert res.exit_code == 0
            assert res.response_text == "ok"
            pool._sessions["p:c"].proc.wait(timeout=10)
    finally:
        pool.close_all()


def test_write_to_dead_process_marks_session_dead(tmp_path: Path, monkeypatch):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    agy = bin_dir / "agy"
    agy.write_text(ONE_SHOT_AGY.format(py=sys.executable))
    agy.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    wd = tmp_path / "wd"
    wd.mkdir()
    pool = WarmProcessPool()
    try:
        pool.run_turn("p:c", "agy", "agy-claude", wd, None, None, "build", True, None, "t1", Budget())
        sess = pool._sessions["p:c"]
        sess.proc.wait(timeout=10)
        sess.proc.poll = lambda: None  # the death is not seen yet; the stdin write is what fails
        with pytest.raises(Exception):
            sess.run_turn("t2", wd, Budget())
        assert not sess.alive
    finally:
        pool.close_all()
