"""A background job runs the user's command with the user's PYTHONPATH, not with rat's source folder added."""
from __future__ import annotations

import time
from pathlib import Path

from rat import jobs


def _wait(jobs_dir, timeout=20.0):
    end = time.time() + timeout
    while time.time() < end:
        got = [r for r in map(jobs._read, jobs_dir.glob("*.json")) if r and r.get("status") == "done"]
        if got:
            return got[0]
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def _run(tmp_path, monkeypatch, pythonpath: str | None) -> str:
    if pythonpath is None:
        monkeypatch.delenv("PYTHONPATH", raising=False)
    else:
        monkeypatch.setenv("PYTHONPATH", pythonpath)
    jobs_dir = tmp_path / "jobs"
    rec = jobs.start('printf "%s" "${PYTHONPATH-<unset>}"', tmp_path, jobs_dir)
    done = _wait(jobs_dir)
    assert done["id"] == rec["id"]
    return Path(done["log"]).read_text()


def test_job_command_does_not_see_rats_source_folder(tmp_path, monkeypatch):
    assert _run(tmp_path, monkeypatch, None) == "<unset>"


def test_job_command_keeps_the_users_own_pythonpath(tmp_path, monkeypatch):
    assert _run(tmp_path, monkeypatch, "/opt/mine") == "/opt/mine"
