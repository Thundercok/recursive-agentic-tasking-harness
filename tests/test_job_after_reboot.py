"""A job record from before a reboot reads as lost, even when its old pid now belongs to another process."""
from __future__ import annotations

import os

from rat import jobs


def _record(**kw):
    rec = {"id": "abc", "status": "running", "pid": os.getpid(), "started": 0.0, "chat_id": "c1"}
    rec.update(kw)
    return rec


def test_job_from_before_a_reboot_is_lost(monkeypatch):
    monkeypatch.setattr(jobs, "_boot_time", lambda: 2_000_000.0, raising=False)
    # the pid is alive (it is this test process), but the record was written under an earlier boot
    assert jobs._lost(_record(boot=1_000_000.0)) is True


def test_running_job_from_this_boot_is_not_lost(monkeypatch):
    monkeypatch.setattr(jobs, "_boot_time", lambda: 2_000_000.0, raising=False)
    assert jobs._lost(_record(boot=2_000_000.0)) is False


def test_start_records_the_boot(tmp_path, monkeypatch):
    # jobs.subprocess is the shared module, so stubbing Popen would also break the sysctl call inside _boot_time
    monkeypatch.setattr(jobs, "_boot_time", lambda: 1_234_567.0)
    monkeypatch.setattr(jobs.subprocess, "Popen", lambda *a, **k: None)
    rec = jobs.start("true", tmp_path, tmp_path / "jobs")
    assert rec["boot"] == 1_234_567.0
