"""`python -m rat.desk --serve` (rat/desk/serve.py): the Web Desk's long-lived route worker.

One JSON request per line in, one answer per line out, in order; each answer is what `python -m rat.desk <route>`
would have printed (stdout, and stderr for an error); each request starts as a new process would.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from rat import budget_guard, desk
from rat.desk import serve

ROOT = Path(__file__).resolve().parents[1]


def test_the_worker_answers_each_request_in_order(tmp_path: Path):
    reqs = [
        {"id": 1, "route": "archive.post_rat_files", "payload": {"filename": "a.exe", "b64": "aGk="}},
        {"id": 2, "route": "archive.nope", "payload": {}},
        {"id": 3, "route": "archive.get_rat_archive_read", "payload": {}},
        {"id": 4, "route": "archive.get_rat_archive_state", "payload": {}},
    ]
    env = dict(os.environ, RAT_STATE_DIR=str(tmp_path / "state"), PYTHONIOENCODING="utf-8")
    out = subprocess.run([sys.executable, "-m", "rat.desk", "--serve"], input="".join(json.dumps(r) + "\n" for r in reqs),
                         capture_output=True, text=True, env=env, cwd=str(ROOT), timeout=120)
    assert out.returncode == 0, out.stderr
    lines = [json.loads(x) for x in out.stdout.splitlines()]
    assert lines[0]["ready"] is True
    answers = lines[1:]
    assert [a["id"] for a in answers] == [1, 2, 3, 4]
    assert json.loads(answers[0]["out"]) == {"ok": False, "error": "Unsupported file type: .exe"}
    assert answers[1]["out"] == "" and "no Desk route 'archive.nope'" in answers[1]["err"]
    assert answers[2]["err"].strip().splitlines()[-1] == "KeyError: 'source'"
    assert json.loads(answers[3]["out"]) == {"available": True, "items": {}, "binnedIds": []}


def test_fresh_puts_back_the_folder_environment_argv_and_caches(tmp_path: Path, monkeypatch):
    cwd, environ, argv = os.getcwd(), dict(os.environ), list(sys.argv)
    try:
        os.chdir(tmp_path)
        os.environ["DESK_SERVE_LEAK"] = "1"
        sys.argv.append("leaked")
        budget_guard._SPENT["leaked"] = (1, 1, "", 1)
        serve.fresh(cwd, environ, argv)
        assert os.getcwd() == cwd and "DESK_SERVE_LEAK" not in os.environ and sys.argv == argv
        assert "leaked" not in budget_guard._SPENT
    finally:
        os.chdir(cwd)
        os.environ.pop("DESK_SERVE_LEAK", None)
        sys.argv[:] = argv


def test_handle_answers_as_a_process_would(monkeypatch):
    import types
    mod = types.ModuleType("rat.desk.servetest")
    mod.__all__ = ["bye", "boom"]
    mod.bye = lambda p: (print('{"partial": true}'), sys.exit("bye said on stderr"))
    mod.boom = lambda p: 1 / 0
    monkeypatch.setitem(sys.modules, "rat.desk.servetest", mod)
    monkeypatch.setattr(desk, "MODULES", (*desk.MODULES, "servetest"))
    a = serve.handle({"id": 7, "route": "servetest.bye", "payload": {}})
    assert a == {"id": 7, "out": '{"partial": true}\n', "err": "bye said on stderr\n"}
    b = serve.handle({"id": 8, "route": "servetest.boom", "payload": {}})
    assert b["out"] == "" and b["err"].strip().splitlines()[-1] == "ZeroDivisionError: division by zero"


def test_a_route_that_prints_a_lot_is_capped_like_a_spawned_process(monkeypatch):
    """The worker sent the whole output (50 MB → a 169 MB worker, a 50 MB line in Node); a spawned route's stdout keeps
    only its last 2-4 MB. The final line survives noise before it; a final line that is itself too big says so."""
    import types
    mod = types.ModuleType("rat.desk.servetest2")
    mod.__all__ = ["noisy", "huge"]
    mod.noisy = lambda p: (print("noise\n" * 1_000_000, end=""), print('{"ok": true}'))
    mod.huge = lambda p: print('{"blob": "' + "x" * (10 * 1024 * 1024) + '"}')
    monkeypatch.setitem(sys.modules, "rat.desk.servetest2", mod)
    monkeypatch.setattr(desk, "MODULES", (*desk.MODULES, "servetest2"))
    a = serve.handle({"id": 1, "route": "servetest2.noisy", "payload": {}})
    assert len(a["out"]) <= 4 * 1024 * 1024 and a["out"].strip().splitlines()[-1] == '{"ok": true}'
    b = serve.handle({"id": 2, "route": "servetest2.huge", "payload": {}})
    assert len(b["out"]) <= 4 * 1024 * 1024
    assert "over 4 MB" in b["err"].strip().splitlines()[-1]
