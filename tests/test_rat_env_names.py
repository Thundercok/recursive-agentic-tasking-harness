"""Every switch that had only a WAKEUP_* name has a RAT_* one, read first; the WAKEUP_* name still works when it is
unset. An empty RAT_REPLY_STYLE still means: send no reply style."""
from __future__ import annotations

import os

import pytest

from rat import prompting
from rat.prompting import DEFAULT_REPLY_STYLE, frame_prompt
from rat.token_diet_surgical import is_diet_bypassed
from rat.ui import dock

NAMES = ("REPLY_STYLE", "NO_DIET", "NO_ASSIST", "LIVE_STEPS", "NO_TITLE", "NO_QUOTA_SYNC")


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for n in NAMES:
        monkeypatch.delenv(f"RAT_{n}", raising=False)
        monkeypatch.delenv(f"WAKEUP_{n}", raising=False)


def test_reply_style_reads_rat_first_then_wakeup(monkeypatch):
    assert DEFAULT_REPLY_STYLE.strip()[:20] in frame_prompt("q", "build")
    monkeypatch.setenv("WAKEUP_REPLY_STYLE", "OLD STYLE")
    assert "OLD STYLE" in frame_prompt("q", "build")
    monkeypatch.setenv("RAT_REPLY_STYLE", "NEW STYLE")
    out = frame_prompt("q", "build")
    assert "NEW STYLE" in out and "OLD STYLE" not in out
    monkeypatch.setenv("RAT_REPLY_STYLE", "")  # set and empty: no style at all, not the old name's
    out = frame_prompt("q", "build")
    assert "OLD STYLE" not in out and DEFAULT_REPLY_STYLE.strip()[:20] not in out


def test_build_contextual_prompt_reads_rat_reply_style(monkeypatch):
    monkeypatch.setenv("WAKEUP_REPLY_STYLE", "OLD STYLE")
    monkeypatch.setenv("RAT_REPLY_STYLE", "NEW STYLE")
    out = prompting.build_contextual_prompt("q", [], include_reply_style=True)
    assert "NEW STYLE" in out and "OLD STYLE" not in out


@pytest.mark.parametrize("rat, wakeup, on", [("1", None, True), (None, "1", True), ("0", "1", False), (None, None, False)])
def test_on_off_switches_read_rat_first(monkeypatch, rat, wakeup, on):
    for n in ("NO_DIET", "LIVE_STEPS"):
        if rat is not None:
            monkeypatch.setenv(f"RAT_{n}", rat)
        if wakeup is not None:
            monkeypatch.setenv(f"WAKEUP_{n}", wakeup)
    assert is_diet_bypassed() is on
    assert dock.live_steps_enabled() is on


def test_no_switch_is_left_with_only_its_wakeup_name():
    from pathlib import Path

    doc = (Path(__file__).resolve().parent.parent / "docs" / "CONFIG.md").read_text(encoding="utf-8")
    assert "## Older names" not in doc
    for n in NAMES:
        assert f"`RAT_{n}`" in doc, n
