"""A transcript whose file name is not UTF-8 (Linux keeps such names as bytes; Python reads them with surrogates)
emptied the Desk's archive and killed its worker on every load.

The worker wrote its answer with json.dumps(ensure_ascii=False) to a strict UTF-8 stream: UnicodeEncodeError, the worker
died, the server started a new one (and the next load killed it again). A route run as its own process printed to a
strict stdout and answered {"available": false, "error": "'utf-8' codec can't encode ...", "entries": []}. Both now
escape a lone surrogate as JSON does (\\udcff) and answer every entry, the bad name included: sent back by the
browser, it reads as the same bytes again.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
BAD = b"bad\xff-name.jsonl"

pytestmark = pytest.mark.skipif(sys.platform in ("darwin", "win32"), reason="only Linux keeps non-UTF-8 names")


def _home(tmp_path: Path) -> dict[str, str]:
    claude = tmp_path / "claude"
    proj = claude / "projects" / "-home-me-proj"
    proj.mkdir(parents=True)
    (proj / "good.jsonl").write_text(json.dumps({"role": "user", "text": "hello good"}) + "\n", encoding="utf-8")
    with open(os.path.join(os.fsencode(proj), BAD), "wb") as fh:
        fh.write(json.dumps({"role": "user", "text": "hello bad"}).encode() + b"\n")
    return dict(os.environ, CLAUDE_CONFIG_DIR=str(claude), RAT_STATE_DIR=str(tmp_path / "state"),
                PYTHONIOENCODING="utf-8", HOME=str(tmp_path))


PAYLOAD = {"source": "claude", "limit": 25}


def _names(answer: dict) -> list[str]:
    return sorted(Path(e["id"]).name for e in answer["entries"])


def test_the_worker_survives_and_answers_every_entry(tmp_path: Path):
    env = _home(tmp_path)
    reqs = [{"id": i, "route": "archive.get_rat_archive_entries", "payload": PAYLOAD} for i in (1, 2)]
    reqs.append({"id": 3, "route": "archive.get_rat_archive_state", "payload": {}})
    out = subprocess.run([sys.executable, "-m", "rat.desk", "--serve"],
                         input="".join(json.dumps(r) + "\n" for r in reqs).encode(), capture_output=True, env=env,
                         cwd=str(ROOT), timeout=120)
    assert out.returncode == 0, out.stderr.decode("utf-8", "replace")[-2000:]
    lines = [json.loads(x) for x in out.stdout.decode("utf-8").splitlines()]  # strict: the protocol is UTF-8
    answers = lines[1:]
    assert [a["id"] for a in answers] == [1, 2, 3], out.stderr.decode("utf-8", "replace")[-2000:]
    first = json.loads(answers[0]["out"].strip().splitlines()[-1])
    assert first["available"] is True, first
    assert _names(first) == ["bad\udcff-name.jsonl", "good.jsonl"]
    second = json.loads(answers[1]["out"].strip().splitlines()[-1])
    first.pop("asOf", None), second.pop("asOf", None)  # the page's own time stamp, not the entries
    assert first == second


def test_the_route_as_a_process_answers_the_same(tmp_path: Path):
    env = _home(tmp_path)
    out = subprocess.run([sys.executable, "-m", "rat.desk", "archive.get_rat_archive_entries"],
                         input=json.dumps(PAYLOAD).encode(), capture_output=True, env=env, cwd=str(ROOT), timeout=120)
    assert out.returncode == 0, out.stderr.decode("utf-8", "replace")[-2000:]
    answer = json.loads(out.stdout.decode("utf-8").strip().splitlines()[-1])
    assert answer["available"] is True, answer
    assert _names(answer) == ["bad\udcff-name.jsonl", "good.jsonl"]
    bad = next(e for e in answer["entries"] if "\udcff" in e["id"])
    assert (tmp_path / "claude" / "projects" / bad["id"]).is_file(), bad  # the escaped name is the same file again


def test_the_bad_entry_opens_when_the_browser_sends_its_id_back(tmp_path: Path):
    env = _home(tmp_path)
    listed = subprocess.run([sys.executable, "-m", "rat.desk", "archive.get_rat_archive_entries"],
                            input=json.dumps(PAYLOAD).encode(), capture_output=True, env=env, cwd=str(ROOT), timeout=120)
    entries = json.loads(listed.stdout.decode("utf-8").strip().splitlines()[-1])["entries"]
    bad_id = next(e["id"] for e in entries if "\udcff" in e["id"])
    # JSON.stringify in Node writes a lone surrogate as "\udcff": json.dumps does the same.
    out = subprocess.run([sys.executable, "-m", "rat.desk", "archive.get_rat_archive_read"],
                         input=json.dumps({"source": "claude", "id": bad_id}).encode(), capture_output=True, env=env,
                         cwd=str(ROOT), timeout=120)
    answer = json.loads(out.stdout.decode("utf-8").strip().splitlines()[-1])
    assert answer["available"] is True and "hello bad" in json.dumps(answer), answer
