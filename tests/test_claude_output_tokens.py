"""Claude's stream gives a message's usage when it begins, with an output of a few tokens, and the real output at its end.
RAT kept the first: from 23 to 30 December it logged 44,786 output tokens of 330,919."""
from __future__ import annotations

from rat.adapters.claude_code import _ModelCalls

START = {"input_tokens": 2, "cache_creation_input_tokens": 500, "cache_read_input_tokens": 9_000, "output_tokens": 3}
END = {**START, "output_tokens": 1_200}


def _stream(calls: _ModelCalls, mid: str, parent: str | None = None, end: dict | None = END) -> None:
    calls.observe_stream({"type": "stream_event", "parent_tool_use_id": parent, "event": {"type": "message_start", "message": {"id": mid}}})
    calls.observe({"id": mid, "usage": START})
    if end is not None:
        calls.observe_stream({"type": "stream_event", "parent_tool_use_id": parent, "event": {"type": "message_delta", "usage": end}})


def test_the_output_is_the_one_at_the_end_of_the_message() -> None:
    calls = _ModelCalls()
    _stream(calls, "m1")
    calls.observe({"id": "m1", "usage": START})  # a block that is told late does not bring the first figure back
    _stream(calls, "m2")
    assert (calls.split.output, calls.split.cache_write, calls.split.cache_read, calls.count) == (2_400, 1_000, 18_000, 2)


def test_a_message_cut_off_in_the_middle_keeps_what_is_known() -> None:
    calls = _ModelCalls()
    _stream(calls, "m1", end=None)
    assert calls.split.output == 3


def test_an_end_that_names_only_the_output_keeps_the_rest() -> None:
    calls = _ModelCalls()
    _stream(calls, "m1", end={"output_tokens": 1_200})
    assert (calls.split.output, calls.split.cache_write, calls.split.cache_read) == (1_200, 500, 9_000)


def test_a_helpers_message_does_not_end_the_main_one() -> None:
    calls = _ModelCalls()
    calls.observe_stream({"type": "stream_event", "event": {"type": "message_start", "message": {"id": "main"}}})
    calls.observe({"id": "main", "usage": START})
    _stream(calls, "helper", parent="t1", end={**START, "output_tokens": 7})
    calls.observe_stream({"type": "stream_event", "event": {"type": "message_delta", "usage": END}})
    assert calls.split.output == 1_207
