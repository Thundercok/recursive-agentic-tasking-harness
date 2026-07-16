"""A job killed by a signal says so ("killed by SIGKILL"), not "exit -9"."""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import pytest

from rat import jobs

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")


def test_killed_job_names_the_signal(tmp_path: Path):
    rec = {"id": "abc", "command": "kill -9 $$", "cwd": str(tmp_path), "log": str(tmp_path / "abc.log"),
           "started": time.time(), "status": "running", "pid": 0}
    p = tmp_path / "abc.json"
    p.write_text(json.dumps(rec))
    jobs.supervise(p)
    head = jobs.result_message(json.loads(p.read_text())).splitlines()[0]
    assert "killed by SIGKILL" in head
    assert "exit -9" not in head


def test_normal_exit_unchanged():
    rec = {"id": "x", "command": "true", "log": "/nonexistent", "status": "done", "exit_code": 3,
           "started": 0, "finished": 60}
    assert "exit 3 after 1.0 min" in jobs.result_message(rec)
