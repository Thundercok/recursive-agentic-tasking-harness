"""rat/desk: the Web Desk's routes as Python functions (they were scripts in string arrays inside server/*.ts).

Every route the server names exists and is importable; `python -m rat.desk` runs one with its payload on stdin and
refuses a name that is not a route; `rat.desk.run` runs one in this process (what tests and the Desk worker use).
"""
from __future__ import annotations

import importlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from rat import desk

ROOT = Path(__file__).resolve().parents[1]


def _server_routes() -> set[str]:
    out: set[str] = set()
    for ts in (ROOT / "server").glob("*.ts"):
        text = ts.read_text(encoding="utf-8")
        out.update(re.findall(r"'((?:%s)\.\w+)'" % "|".join(desk.MODULES), text))
    return out


def test_every_route_the_server_names_is_a_desk_function():
    routes = _server_routes()
    assert routes, "no deskRoute(...) in server/*.ts"
    for route in sorted(routes):
        assert callable(desk.resolve(route)), route


def test_every_desk_function_is_named_by_the_server():
    named = _server_routes()
    for mod in desk.MODULES:
        try:
            module = importlib.import_module(f"rat.desk.{mod}")
        except ModuleNotFoundError:
            continue
        for name in module.__all__:
            assert f"{mod}.{name}" in named, f"rat.desk.{mod}.{name} is not used by the server"


@pytest.mark.parametrize("route", ["status", "archive.nope", "archive._private", "os.system", "archive.__init__"])
def test_a_name_that_is_not_a_route_is_refused(route: str):
    with pytest.raises(LookupError):
        desk.resolve(route)
    out = subprocess.run([sys.executable, "-m", "rat.desk", route], input="{}", capture_output=True, text=True,
                         cwd=str(ROOT), timeout=60)
    assert out.returncode == 2 and "no Desk route" in out.stderr


def test_python_m_rat_desk_runs_a_route_with_its_payload(tmp_path: Path):
    env = dict(os.environ, RAT_STATE_DIR=str(tmp_path / "state"), PYTHONIOENCODING="utf-8")
    out = subprocess.run([sys.executable, "-m", "rat.desk", "archive.post_rat_files"],
                         input=json.dumps({"filename": "a.exe", "b64": "aGk="}), capture_output=True, text=True,
                         env=env, cwd=str(ROOT), timeout=60)
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout) == {"ok": False, "error": "Unsupported file type: .exe"}


def test_run_returns_what_the_route_printed(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    got = json.loads(desk.run("archive.post_rat_files", {"filename": "a.txt", "b64": "aGk="}))
    assert got["ok"] is True and Path(got["path"]).read_bytes() == b"hi"
    assert json.loads(desk.run("archive.get_rat_archive_state", {})) == {"available": True, "items": {}, "binnedIds": []}
