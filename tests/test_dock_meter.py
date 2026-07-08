"""Running-turn meter in the dock headline."""
from __future__ import annotations

from agent_p_core.runtime import ActiveRunSnapshot
from agent_p_core.ui.dock import _run_meter
from agent_p_core.ui.theme import _ANSI_VIS_RE


def _snap(**kw) -> ActiveRunSnapshot:
    base = dict(session_key="k", agent="claude", mode="build", started_at=100.0, tokens=0,
                tokens_exact=False, step=0, preview="thinking…")
    base.update(kw)
    return ActiveRunSnapshot(**base)


def _plain(s: str) -> str:
    return _ANSI_VIS_RE.sub("", s)


def test_meter_shows_only_elapsed_before_any_progress() -> None:
    assert _plain(_run_meter(_snap(), now=104.0)) == "4.0s"


def test_meter_adds_tokens_and_step() -> None:
    snap = _snap(tokens=42_300, step=7, last_activity_at=289.0)
    assert _plain(_run_meter(snap, now=290.0)).startswith("3m 10s · ~42k tok · step 7")


def test_meter_marks_exact_token_counts_without_tilde() -> None:
    snap = _snap(tokens=900, tokens_exact=True, step=1, last_activity_at=103.0)
    assert "900 tok" in _plain(_run_meter(snap, now=104.0))
    assert "~" not in _plain(_run_meter(snap, now=104.0))


def test_quiet_hint_stays_silent_during_normal_thinking() -> None:
    from agent_p_core.ui.dock import _quiet_hint

    assert _quiet_hint(25, elapsed_s=60) == ""
    assert _quiet_hint(60, elapsed_s=600) == ""  # late in a big turn the bar is 90s


def test_quiet_hint_flags_then_escalates() -> None:
    from agent_p_core.ui.dock import _quiet_hint

    assert _quiet_hint(45, elapsed_s=60) == "quiet 45s"
    assert _quiet_hint(200, elapsed_s=900) == "quiet 3m 20s · ^C?"
