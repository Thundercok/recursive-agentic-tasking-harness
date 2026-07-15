"""/watch off during a run kills the command, and the late run no longer overwrites the saved "off" status."""
from __future__ import annotations

import json
import time
from pathlib import Path

from rat.config import WakeupConfig
from rat.store import WorkspaceStore
from rat.watcher import WatchManager, _watch_status_file


def test_stop_kills_the_running_command_and_keeps_off(tmp_path: Path):
    proj = tmp_path / "p"
    proj.mkdir()
    marker = tmp_path / "finished"
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    m = WatchManager()
    w = m.start(store, proj, "c1", f"sleep 2; touch {marker}; echo tests ok")
    assert _poll(lambda: w.status().state == "running")
    time.sleep(0.3)                                # the command has started
    t0 = time.monotonic()
    m.stop(store, proj)
    assert time.monotonic() - t0 < 1.5            # did not wait out the run
    time.sleep(2.5)
    assert not marker.exists()                     # the command was killed
    saved = json.loads(_watch_status_file(store, proj.resolve()).read_text())
    assert saved["state"] == "off" and saved["enabled"] is False


def _poll(pred, timeout: float = 5.0) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()
