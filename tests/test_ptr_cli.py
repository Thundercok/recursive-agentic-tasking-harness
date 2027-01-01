"""The CLI adapter, run as a subprocess (python -m rat.ptr, rat ptr)."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def env(tmp_path):
    # PATH without the agent CLIs: if `rat ptr` ever stopped forwarding, rat would route "ptr ..." to a real model
    path = os.pathsep.join([str(Path(sys.executable).parent), "/usr/bin", "/bin"])
    return {**os.environ, "RAT_PTR_STORE": str(tmp_path / "store"), "RAT_PTR_AGENT": "", "PATH": path}


def _run(env, *args, stdin: bytes = b"", module="rat.ptr"):
    return subprocess.run([sys.executable, "-m", module, *args], cwd=ROOT, env=env, input=stdin,
                          capture_output=True, timeout=60)


def test_put_then_deref_roundtrip_via_stdin(env):
    out = _run(env, "put", "--kind", "text", "--title", "greeting", stdin=b"hi\n")
    assert out.returncode == 0, out.stderr
    card = out.stdout.decode().strip()
    assert card.startswith("[ptr://blob/sha256:") and '"greeting" · by cli]' in card
    ptr = card[1:].split(" · ")[0]
    back = _run(env, "deref", ptr)
    assert back.returncode == 0 and back.stdout == b"hi\n\n"
    as_json = json.loads(_run(env, "deref", ptr, "--json").stdout)
    assert as_json["ok"] and as_json["text"] == "hi\n" and as_json["oid"].startswith("sha256:")
    put_json = json.loads(_run(env, "put", "--kind", "code", "--json", stdin=b"\xff\xfe binary").stdout)
    assert put_json["ok"] and " · bytes · " in put_json["text"]


def test_error_exit_code_2_and_json_error_shape(env):
    bad = _run(env, "deref", "ptr://agent/x")
    assert bad.returncode == 2 and bad.stderr.decode().startswith("ERROR BAD_PTR:")
    data = json.loads(_run(env, "deref", "ptr://blob/sha256:12345678", "--json").stdout)
    assert data["ok"] is False and data["error"]["code"] == "NOT_FOUND" and data["error"]["message"]
    usage = _run(env, "grep")
    assert usage.returncode == 1


def test_set_ref_and_ref_log(env):
    oid = json.loads(_run(env, "put", "--kind", "text", "--json", stdin=b"one").stdout)["oid"]
    assert _run(env, "set-ref", "task/t/out", oid, "--expected-old", "-").returncode == 0
    clash = _run(env, "set-ref", "task/t/out", oid, "--expected-old", "-", "--json")
    assert clash.returncode == 2 and json.loads(clash.stdout)["error"]["code"] == "CAS_MISMATCH"
    log = _run(env, "ref", "task/t/out", "--log")
    assert log.returncode == 0 and "none ->" in log.stdout.decode()


def test_rat_ptr_subcommand_forwards(env):
    out = _run(env, "put", "--kind", "text", stdin=b"forwarded\n")
    ptr = out.stdout.decode().strip()[1:].split(" · ")[0]
    card = _run(env, "ptr", "card", ptr, module="rat")
    assert card.returncode == 0, card.stderr
    assert card.stdout.decode().strip() == out.stdout.decode().strip()


def test_cli_import_is_light(env):
    out = subprocess.run([sys.executable, "-X", "importtime", "-m", "rat.ptr", "--help"], cwd=ROOT, env=env,
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0 and "deref" in out.stdout and "set-ref" in out.stdout
    imported = {line.split("|")[-1].strip() for line in out.stderr.splitlines() if "|" in line}
    assert not imported & {"rat.engine", "rat.runtime", "rat.store"}, sorted(imported & {"rat.engine"})


def test_gc_dry_run_via_cli(env):
    _run(env, "put", "--kind", "text", stdin=b"loose\n")
    out = _run(env, "gc", "--dry-run", "--grace-days", "0", "--json")
    data = json.loads(out.stdout)
    assert out.returncode == 0 and data["detail"]["swept"] >= 1 and data["text"].startswith("would sweep")
