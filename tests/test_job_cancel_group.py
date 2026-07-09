"""`rat job cancel` ends the whole job, even a command that ignores SIGTERM."""
from __future__ import annotations

import os
import subprocess
import sys
import time

import pytest

from rat import jobs

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="process groups are POSIX")


def _group_alive(pgid: int) -> bool:
    out = subprocess.run(["ps", "-A", "-o", "pgid=,stat="], capture_output=True, text=True, check=False).stdout
    return any(p[0] == str(pgid) and not p[1].startswith("Z") for p in (ln.split() for ln in out.splitlines()) if len(p) == 2)


def test_cancel_kills_a_command_that_ignores_sigterm(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs, "CANCEL_GRACE_S", 0.5, raising=False)
    rec = jobs.start("trap '' TERM; sleep 30; sleep 30", tmp_path, tmp_path / "jobs")
    path = tmp_path / "jobs" / f"{rec['id']}.json"
    pid = 0
    for _ in range(100):
        pid = int((jobs._read(path) or {}).get("pid") or 0)
        if pid:
            break
        time.sleep(0.05)
    assert pid, "supervisor never recorded its pid"
    time.sleep(0.3)  # let the shell set its trap
    try:
        assert jobs.cancel(rec["id"], tmp_path / "jobs")
        for _ in range(60):
            if not _group_alive(pid):
                break
            time.sleep(0.05)
        assert not _group_alive(pid), "the job kept running after cancel"
    finally:
        if _group_alive(pid):
            os.killpg(pid, 9)  # leave nothing behind when the old code fails
