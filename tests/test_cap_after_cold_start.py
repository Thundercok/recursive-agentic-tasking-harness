"""A cold agent spends more than a small turn's cap before it can do anything: that first call must not end the run."""
from __future__ import annotations

import pytest

from rat.adapters.base import Budget, turn_cap_hit
from rat.adapters.claude_code import _ModelCalls

LIGHT = Budget(turn_token_cap=20_000)


def test_a_short_gemini_message_is_not_stopped_by_its_own_start():
    assert turn_cap_hit(LIGHT, 28_127, 1, first_call=28_127) == ""  # what one question cost on 2026-12-29
    assert turn_cap_hit(LIGHT, 28_127 + 3 * 5_000, 4, first_call=28_127) == ""  # a few warm calls after it


def test_a_small_turn_that_keeps_going_is_still_stopped():
    assert "turn token cap" in turn_cap_hit(LIGHT, 28_127 + 20_000, 6, first_call=28_127)


@pytest.mark.parametrize("cap, first, burn, stops", [
    (120_000, 40_500, 121_500, True), (120_000, 40_500, 119_000, False),  # a larger cap has the room already
    (5_000, 3_000, 8_000, True), (5_000, 3_000, 7_000, False),            # a cap the user made small stays small
    (20_000, 0, 20_000, True),                                            # nothing known about the first call
])
def test_the_cap_itself_does_not_grow(cap, first, burn, stops):
    assert bool(turn_cap_hit(Budget(turn_token_cap=cap), burn, 3, first_call=first)) is stops


def test_claude_knows_what_its_first_call_cost():
    calls = _ModelCalls()
    assert calls.first == 0
    for mid, tokens in (("m1", 24_000), ("m1", 24_300), ("m2", 900)):  # a message repeats its usage while it streams
        calls.observe({"id": mid, "usage": {"input_tokens": 10, "cache_creation_input_tokens": tokens - 10}})
    assert (calls.first, calls.billable) == (24_300, 25_200)


def test_a_gemini_run_that_answers_after_a_cold_start_ends_well(tmp_path, monkeypatch):
    from rat.adapters.agy import AgyAdapter
    from tests import test_agy_capped_run_spend as fake

    wd = fake._fake(tmp_path, monkeypatch)
    agy = tmp_path / "bin" / "agy"
    agy.write_text(agy.read_text().replace("range(50)", "range(1)").replace("40000", "27760"))
    res = AgyAdapter(model="gemini-4-neon-low").run("hi", wd, Budget(max_seconds=30, turn_token_cap=20_000), on_delta=lambda _d: None)
    assert res.stopped_reason == "" and res.exit_code == 0
