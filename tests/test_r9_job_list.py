"""`rat job list` says how each finished job ended (exit code) and lists jobs oldest first, not by random id."""
from __future__ import annotations

import json
import time

from rat import jobs


def _rec(d, jid, started, **kw):
    rec = {"id": jid, "command": f"cmd-{jid}", "cwd": "/", "started": started, "status": "done", "pid": 1,
           "exit_code": 0, "finished": started + 60, "log": str(d / f"{jid}.log"), **kw}
    (d / f"{jid}.json").write_text(json.dumps(rec))


def test_list_shows_exit_and_order(tmp_path, monkeypatch, capsys):
    d = tmp_path / "jobs"
    d.mkdir()
    now = time.time()
    _rec(d, "aaaa", now - 10, exit_code=1)
    _rec(d, "zzzz", now - 1000)
    monkeypatch.setenv("RAT_JOBS_DIR", str(d))
    assert jobs.main(["list"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[0].startswith("zzzz") and lines[1].startswith("aaaa")
    assert "exit 1" in lines[1] and "exit 0" in lines[0]
