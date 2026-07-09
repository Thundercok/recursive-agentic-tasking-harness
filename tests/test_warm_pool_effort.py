"""Changing /effort starts a fresh warm agy process instead of reusing one started with the old effort."""
from __future__ import annotations

import stat
import sys
from pathlib import Path

import pytest

from rat.adapters.base import Budget
from rat.warm_pool import WarmProcessPool

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake agy is a POSIX script")

FAKE_AGY = """#!{py}
import sys, json
with open({log!r}, "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\\n")
for line in sys.stdin:
    print(json.dumps({{"event": "result", "result": {{"response": "ok", "conversation_id": "c1"}}}}), flush=True)
"""


def test_effort_change_respawns(tmp_path: Path, monkeypatch):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "argv.log"
    agy = bin_dir / "agy"
    agy.write_text(FAKE_AGY.format(py=sys.executable, log=str(log)))
    agy.chmod(agy.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{bin_dir}:" + __import__("os").environ["PATH"])
    wd = tmp_path / "wd"
    wd.mkdir()
    pool = WarmProcessPool()
    try:
        for eff, cid in (("low", None), ("max", "c1")):
            res, _ = pool.run_turn("p:c", "agy", "agy-claude", wd, None, eff, "build", True, cid, "hi", Budget())
            assert res.exit_code == 0
    finally:
        pool.close_all()
    spawned = log.read_text().splitlines()
    assert [ln.split("--effort ")[-1] for ln in spawned] == ["low", "max"]
