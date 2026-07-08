import json
import os
import time

from agent_p_core import jobs, lifeline


def _wait(jobs_dir, timeout=20.0):
    end = time.time() + timeout
    while time.time() < end:
        got = jobs.claim_finished(jobs_dir)
        if got:
            return got
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def test_job_reports_to_its_chat_once(tmp_path, monkeypatch):
    with jobs.for_chat(tmp_path, tmp_path, "c1"):
        for key, value in jobs.env_vars().items():
            monkeypatch.setenv(key, value)
    jobs_dir = tmp_path / "jobs"
    jobs.start("echo hello @secret.txt; exit 3", tmp_path, jobs_dir)

    (record,) = _wait(jobs_dir)
    assert (record["chat_id"], record["exit_code"]) == ("c1", 3)
    message = jobs.result_message(record)
    assert "exit 3" in message and "hello" in message and "@secret" not in message
    assert jobs.claim_finished(jobs_dir) == []


def test_spawn_inside_a_chat_gets_the_job_variables(tmp_path):
    with jobs.for_chat(tmp_path, tmp_path, "c2"):
        proc = lifeline.popen(["sh", "-c", "echo $AGENT_P_JOB_CHAT"], stdout=-1, text=True, start_new_session=True)
    out, _ = proc.communicate(timeout=10)
    lifeline.release(proc)
    assert out.strip() == "c2"
    assert jobs.prompt_hint() == ""


def test_job_survives_its_caller_process_group_and_can_be_cancelled(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENT_P_JOB_CHAT", "c3")
    monkeypatch.delenv("AGENT_P_JOB_OWNER", raising=False)
    jobs_dir = tmp_path / "jobs"
    record = jobs.start("sleep 30", tmp_path, jobs_dir)
    path = jobs_dir / f"{record['id']}.json"
    end = time.time() + 20
    while not (jobs._read(path) or {}).get("pid") and time.time() < end:
        time.sleep(0.1)
    pid = jobs._read(path)["pid"]
    assert os.getpgid(pid) != os.getpgrp()
    assert jobs.claim_finished(jobs_dir) == []
    assert jobs.cancel(record["id"], jobs_dir)


def _job_record(job_id, **overrides):
    record = {
        "id": job_id,
        "command": "true",
        "cwd": ".",
        "project": "",
        "chat_id": "chat-1",
        "owner": 0,
        "log": "",
        "started": time.time(),
        "status": "done",
        "pid": 0,
        "exit_code": 0,
        "finished": time.time(),
    }
    record.update(overrides)
    return record


def test_dead_supervisor_is_reported_as_lost_once(tmp_path, monkeypatch):
    jobs_dir = tmp_path / "jobs"
    jobs_dir.mkdir()
    path = jobs_dir / "deadbeef.json"
    path.write_text(
        json.dumps(
            _job_record("deadbeef", status="running", pid=987654321, exit_code=None, finished=None)
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(jobs, "_alive", lambda _pid: False)

    (record,) = jobs.claim_finished(jobs_dir)

    assert record["status"] == "lost"
    assert record["id"] == "deadbeef"
    assert jobs.claim_finished(jobs_dir) == []
    assert (jobs_dir / "deadbeef.delivered").exists()


def test_running_job_without_supervisor_pid_expires_after_start_grace(tmp_path):
    jobs_dir = tmp_path / "jobs"
    jobs_dir.mkdir()
    path = jobs_dir / "nopid000.json"
    path.write_text(
        __import__("json").dumps(
            _job_record("nopid000", status="running", pid=0, started=time.time() - jobs.START_GRACE_S - 1,
                        exit_code=None, finished=None)
        ),
        encoding="utf-8",
    )

    (record,) = jobs.claim_finished(jobs_dir)

    assert record["status"] == "lost"
    assert jobs.claim_finished(jobs_dir) == []


def test_malformed_and_unowned_jobs_are_not_delivered(tmp_path):
    jobs_dir = tmp_path / "jobs"
    jobs_dir.mkdir()
    malformed = jobs_dir / "malformed.json"
    malformed.write_text("{not json", encoding="utf-8")
    no_chat = jobs_dir / "nochat00.json"
    no_chat.write_text(__import__("json").dumps(_job_record("nochat00", chat_id="")), encoding="utf-8")

    assert jobs.claim_finished(jobs_dir) == []
    assert malformed.exists()
    assert no_chat.exists()


def test_two_claimers_deliver_a_finished_job_only_once(tmp_path, monkeypatch):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    jobs_dir = tmp_path / "jobs"
    jobs_dir.mkdir()
    path = jobs_dir / "race0001.json"
    path.write_text(__import__("json").dumps(_job_record("race0001")), encoding="utf-8")

    original_read = jobs._read
    both_read = threading.Barrier(2)

    def synchronized_read(candidate):
        record = original_read(candidate)
        if candidate == path and record is not None:
            both_read.wait(timeout=5)
        return record

    monkeypatch.setattr(jobs, "_read", synchronized_read)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _n: jobs.claim_finished(jobs_dir), range(2)))

    assert sum(len(result) for result in results) == 1
    assert (jobs_dir / "race0001.delivered").exists()
