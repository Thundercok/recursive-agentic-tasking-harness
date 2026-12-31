"""A run rat stopped itself (the cap or the loop guard) does not print the agent's stderr in red: the kill signal
was rat's, not an agent crash. Only the cap stop was exempt before."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat.style import C_ERROR
from rat.ui.events import ShellEventView
from tests.test_turn_card import _outcome


@pytest.mark.parametrize("reason", ["turn_cap", "loop_guard"])
@pytest.mark.parametrize("streamed", [True, False])
def test_a_stop_rat_made_prints_no_red_stderr(reason: str, streamed: bool):
    shown: list[str] = []
    v = ShellEventView.__new__(ShellEventView)
    v.runtime = SimpleNamespace(queued_count=lambda *a: 0)
    v.pending_ask = {}
    v._footer = lambda *a: "<footer>"
    o = _outcome()
    o = replace(o, response_text="Working…" if streamed else "",
                result=replace(o.result, exit_code=-15, stderr="New untracked files: tmp.txt", stopped_reason=reason))
    ev = SimpleNamespace(cancelled=False, error=None, outcome=o, session_key="s", had_streamed_output=streamed,
                         project_dir=Path("."))
    v._emit_finished(ev, shown.append)
    assert not any("New untracked files" in s for s in shown), shown
    assert not any(s.startswith(C_ERROR) for s in shown)


def test_an_agent_failure_still_shows_its_stderr():
    shown: list[str] = []
    v = ShellEventView.__new__(ShellEventView)
    v.runtime = SimpleNamespace(queued_count=lambda *a: 0)
    v.pending_ask = {}
    v._footer = lambda *a: "<footer>"
    o = _outcome()
    o = replace(o, response_text="Working…", result=replace(o.result, exit_code=1, stderr="boom", stopped_reason=""))
    ev = SimpleNamespace(cancelled=False, error=None, outcome=o, session_key="s", had_streamed_output=True,
                         project_dir=Path("."))
    v._emit_finished(ev, shown.append)
    assert any("boom" in s for s in shown)
