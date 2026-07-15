"""Every turn starts with one bold line; steps fold into one summary line by default."""
from __future__ import annotations

import re

from rat.ui.blocks import format_turn_marker
from rat.ui.dock import live_steps_enabled

ANSI = re.compile(r"\x1b\[[0-9;]*m")


def test_marker_is_one_truncated_line():
    t = ANSI.sub("", format_turn_marker("first line\nsecond", width=40))
    assert t.startswith("━━ ▸ first line") and "\n" not in t
    assert len(ANSI.sub("", format_turn_marker("x" * 300, width=40))) <= 40


def test_marker_flags_queued():
    assert "queued" in ANSI.sub("", format_turn_marker("go", queued=True))


def test_steps_fold_by_default(monkeypatch):
    monkeypatch.delenv("WAKEUP_LIVE_STEPS", raising=False)
    assert not live_steps_enabled()
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", "1")
    assert live_steps_enabled()
