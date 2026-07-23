from __future__ import annotations

import tempfile
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import model_ladder
from rat.adapters.base import AgentResult
from rat.engine import WakeupEngine as Engine
from rat.outcomes import TurnOutcome
from rat.verifier import VerificationReport


def _out(text: str, reason: str = "turn_cap"):
    capped = reason == "turn_cap"
    res = AgentResult(stdout="", stderr="", exit_code=1 if capped else 0, diff="", agent_name="agy-gemini", tokens=10,
                      stopped_reason=reason)
    return TurnOutcome("t", res, VerificationReport(status="low"), Path("raw"), text)


class _Fake(Engine):
    """The engine with scripted attempts: the first reply is the user's own turn."""

    def __init__(self, replies):
        self.cfg = SimpleNamespace(state_dir=Path(tempfile.gettempdir()))
        self.replies = list(replies)
        self.calls: list[tuple] = []

    def _execute_chat_turn(self, prompt, workdir, *args, **kwargs):
        self.calls.append((prompt, args, kwargs))
        return self.replies.pop(0)


def _run(fake, out, **kwargs):
    """The whole turn, whose first attempt gives `out`; `fake.calls` keeps the calls after it."""
    fake.replies.insert(0, out)
    result = fake.execute_chat_turn("task", Path(tempfile.gettempdir()), "chat", **kwargs)
    assert fake.calls.pop(0)[0] == "task"
    return result


@pytest.fixture(autouse=True)
def _default_limit(monkeypatch):
    monkeypatch.delenv("RAT_AUTO_CONTINUE", raising=False)


def test_no_cap_means_no_continue():
    fake = _Fake([])
    out = _out("done", reason="end_turn")
    assert _run(fake, out).response_text == "done"
    assert fake.calls == []


def test_cap_then_finish_resumes_once():
    fake = _Fake([_out("part two", reason="end_turn")])
    result = _run(fake, _out("part one"))
    assert len(fake.calls) == 1
    assert fake.calls[0][0] == model_ladder.CONTINUE_PROMPT
    assert result.response_text == "part two"


def test_default_is_one_round_so_a_second_cap_stops():
    fake = _Fake([_out("b"), _out("c")])
    result = _run(fake, _out("a"))
    assert len(fake.calls) == 1
    assert result.response_text == "b" and result.result.stopped_reason == "turn_cap"


def test_limit_is_respected(monkeypatch):
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "2")
    fake = _Fake([_out("b"), _out("c"), _out("d")])
    result = _run(fake, _out("a"))
    assert len(fake.calls) == 2
    assert result.response_text == "c"


def test_zero_turns_auto_continue_off(monkeypatch):
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "0")
    fake = _Fake([_out("b")])
    _run(fake, _out("a"))
    assert fake.calls == []


def test_cancel_before_round_stops(monkeypatch):
    cancel = threading.Event()
    cancel.set()
    fake = _Fake([_out("b")])
    _run(fake, _out("a"), cancel_event=cancel)
    assert fake.calls == []


def test_cancel_during_round_stops_next_round(monkeypatch):
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "5")
    cancel = threading.Event()
    replies = [_out("b"), _out("c"), _out("d")]

    class _Cancelling(_Fake):
        def _execute_chat_turn(self, prompt, workdir, *args, **kwargs):
            reply = super()._execute_chat_turn(prompt, workdir, *args, **kwargs)
            if prompt == model_ladder.CONTINUE_PROMPT:
                cancel.set()
            return reply

    fake = _Cancelling(replies)
    _run(fake, _out("a"), cancel_event=cancel)
    assert len(fake.calls) == 1


def test_stall_same_text_stops_after_one_round(monkeypatch):
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "5")
    fake = _Fake([_out("same"), _out("never used")])
    result = _run(fake, _out("same"))
    assert len(fake.calls) == 1
    assert result.response_text == "same"


def test_non_number_env_falls_back_to_default(monkeypatch):
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "lots")
    fake = _Fake([_out("b", reason="end_turn")])
    _run(fake, _out("a"))
    assert len(fake.calls) == 1


def test_stall_ignores_surrounding_whitespace(monkeypatch):
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "5")
    fake = _Fake([_out("  same\n")])
    _run(fake, _out("same"))
    assert len(fake.calls) == 1


def test_on_continue_callback_reports_round_and_limit(monkeypatch):
    monkeypatch.setenv("RAT_AUTO_CONTINUE", "3")
    seen: list[tuple[int, int]] = []
    fake = _Fake([_out("b"), _out("c", reason="end_turn")])
    _run(fake, _out("a"), on_continue=lambda r, lim: seen.append((r, lim)))
    assert seen == [(1, 3), (2, 3)]
