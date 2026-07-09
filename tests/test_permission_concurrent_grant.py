"""Rules granted at the same moment from several processes all end up in the settings file."""
from __future__ import annotations

import json
import multiprocessing as mp
import sys

import pytest

from rat import permissions

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="flock is POSIX only")


def _grant(path: str, who: int, start) -> None:
    start.wait()
    for i in range(15):
        permissions.add_allow_rules([f"Bash(tool{who}-{i}:*)"], permissions.Path(path))


def test_parallel_grants_keep_every_rule(tmp_path):
    settings = tmp_path / ".claude" / "settings.local.json"
    settings.parent.mkdir()
    settings.write_text('{"permissions": {"allow": []}}\n', encoding="utf-8")
    ctx = mp.get_context("fork")
    start = ctx.Event()
    procs = [ctx.Process(target=_grant, args=(str(settings), w, start)) for w in range(6)]
    for p in procs:
        p.start()
    start.set()
    for p in procs:
        p.join(60)
    assert [p.exitcode for p in procs] == [0] * 6
    allow = json.loads(settings.read_text(encoding="utf-8"))["permissions"]["allow"]
    assert len(allow) == 6 * 15 == len(set(allow))
    assert sorted(f.name for f in settings.parent.iterdir()) == ["settings.local.json"]
