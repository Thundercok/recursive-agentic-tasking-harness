"""Rows RAT draws never run past the terminal's edge: wide glyphs and narrow windows included."""
from __future__ import annotations

from pathlib import Path

import pytest
from rich.console import Console

from rat.commands import CommandContext
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionConfig, SessionManager
from rat.ui import ShellEventView
from rat.ui.theme import _fit, _vis_len


@pytest.fixture
def ctx(tmp_path: Path) -> CommandContext:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    return CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "c1")


@pytest.mark.parametrize("text", ["日本語のテキスト" * 10, "🚀 deploy " * 10, "\x1b[1m" + "漢字" * 30 + "\x1b[0m"])
def test_fit_cuts_wide_glyphs_by_columns(text) -> None:
    assert _vis_len(_fit(text, 20)) <= 20
