"""A check, hook or /watch command that prints bytes that aren't UTF-8 still reports its result."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from rat.hooks import HookSpec, run_one_hook
from rat.verifier import run_check
from rat.watcher import _run_watch_cmd

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="uses printf")
CMD = "printf 'caf\\351 test failed\\n'; exit 1"


def test_check(tmp_path: Path):
    r = run_check(CMD, tmp_path, timeout=10)
    assert r.exit_code == 1 and "caf� test failed" in r.tail


def test_hook(tmp_path: Path):
    r = run_one_hook(HookSpec("post_turn", CMD), tmp_path)
    assert r.exit_code == 1 and "test failed" in r.tail


def test_watch(tmp_path: Path):
    code, _secs, tail, *_ = _run_watch_cmd(CMD, tmp_path, timeout=10)
    assert code == 1 and "test failed" in tail
