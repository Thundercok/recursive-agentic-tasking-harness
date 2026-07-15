import json
import time

from rat import jobs


def test_job_from_before_a_reboot_is_claimed_even_if_owner_pid_is_reused(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs, "_boot_time", lambda: 2_000_000.0)
    rec = {"id": "abc12345", "command": "make test", "cwd": "/tmp", "project": "/tmp", "chat_id": "c-1",
           "owner": 1, "log": str(tmp_path / "abc12345.log"), "started": time.time() - 9000,
           "status": "running", "pid": 1, "boot": 2_000_000.0 - 3600, "exit_code": None}
    (tmp_path / "abc12345.json").write_text(json.dumps(rec))
    claimed = jobs.claim_finished(tmp_path)
    assert [r["id"] for r in claimed] == ["abc12345"]
    assert claimed[0]["status"] == "lost"


def test_live_owner_in_the_same_boot_still_keeps_its_job(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs, "_boot_time", lambda: 2_000_000.0)
    rec = {"id": "def67890", "command": "make test", "cwd": "/tmp", "project": "/tmp", "chat_id": "c-1",
           "owner": 1, "log": "", "started": time.time(), "status": "done", "pid": 0,
           "boot": 2_000_000.0, "exit_code": 0}
    (tmp_path / "def67890.json").write_text(json.dumps(rec))
    assert jobs.claim_finished(tmp_path) == []
