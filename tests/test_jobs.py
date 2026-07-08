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
