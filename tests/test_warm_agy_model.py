"""A warm agy-gemini turn runs on the lane's default model, the same as a cold turn."""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="fake agy is a POSIX script")

FAKE_AGY = """#!{py}
import sys, json
if "--version" in sys.argv:
    print("agy 1.0"); sys.exit(0)
with open({log!r}, "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\\n")
if "-p" in sys.argv:
    print(json.dumps({{"response": "ok", "conversation_id": "c1"}})); sys.exit(0)
for line in sys.stdin:
    print(json.dumps({{"event": "result", "result": {{"response": "ok", "conversation_id": "c1"}}}}), flush=True)
"""


def test_warm_turn_keeps_lane_default_model(tmp_path: Path, monkeypatch):
    from rat.adapters import DEFAULT_AGY_GEMINI_MODEL
    from rat.engine import WakeupEngine

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "argv.log"
    agy = bin_dir / "agy"
    agy.write_text(FAKE_AGY.format(py=sys.executable, log=str(log)))
    agy.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    wd = tmp_path / "wd"
    wd.mkdir()
    eng = WakeupEngine()
    try:
        for wk in (None, "proj:chat1"):
            eng.execute_once(agent="agy-gemini", prompt="hi", workdir=wd, model=None, use_worktree=False,
                             conversation_id=None, effort="medium", warm_key=wk)
    finally:
        eng.warm_pool.close_all()
    # a background `agy models` catalog refresh may log its own line; only the two turns matter here
    cold, warm = [ln for ln in log.read_text().splitlines() if ln.split()[:1] != ["models"]][:2]
    assert "--model" in cold
    want = cold.split("--model ")[1].split()[0]
    assert want.startswith(DEFAULT_AGY_GEMINI_MODEL)
    assert f"--model {want}" in warm
