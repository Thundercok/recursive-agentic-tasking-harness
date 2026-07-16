"""A turn that crashes always tells the user something: an exception without a message no longer shows nothing,
and an internal error (KeyError) names its kind instead of a bare quoted word."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.outcomes import RouteDecision
from rat.runtime import ExecutionManager, TurnFinishedEvent
from rat.session import SessionManager


def _finish(tmp_path: Path, exc: BaseException) -> TurnFinishedEvent:
    proj = tmp_path / "p"
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.choose_agent = lambda prompt="", preferred=None, **kw: RouteDecision("claude", "t", ())  # type: ignore[method-assign]
    em = ExecutionManager(eng, SessionManager(eng.store))

    def boom(*_a, **_k):
        raise exc

    em.application.execute = boom  # type: ignore[method-assign]
    em.submit(proj, "c1", "hello")
    while True:
        ev = em.event_queue.get(timeout=10)
        if isinstance(ev, TurnFinishedEvent):
            return ev


@pytest.mark.parametrize("exc, want", [
    (RuntimeError(), "RuntimeError"),
    (KeyError("conversation_id"), "KeyError"),
    (RuntimeError("chat token budget reached"), "chat token budget reached"),
])
def test_error_text(tmp_path: Path, exc: BaseException, want: str):
    ev = _finish(tmp_path, exc)
    assert ev.error and want in ev.error
