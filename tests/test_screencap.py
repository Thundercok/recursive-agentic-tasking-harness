"""The gate screenshots come from tools/screencap: a pty driver and a small VT100 screen."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "screencap"))
from vt import Screen  # noqa: E402


def test_vt_keeps_escape_split_across_reads():
    s = Screen(10, 2)
    s.feed("\x1b[3")
    s.feed("1mX")
    assert s.text().splitlines()[0] == "X"


def test_vt_keeps_osc_title_split_across_reads():
    s = Screen(10, 2)
    s.feed("\x1b]0;my ch")
    s.feed("at\x07ok")
    assert s.title == "my chat"
    assert s.text().splitlines()[0] == "ok"
