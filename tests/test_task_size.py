"""A follow-up message has the size of the task it goes on with, and the caps stop runaways, not work."""
from __future__ import annotations

import json
from dataclasses import replace

from rat import model_ladder as ml
from rat.config import WakeupConfig
from rat.order import size_of
from rat.resource_policy import classify_task
from rat.store import SessionTurn, WorkspaceStore

BIG = "Refactor the verifier across all modules, migrate the callers and debug the race condition in the runtime"


def _turn(prompt: str) -> SessionTurn:
    return SessionTurn.make("claude_code", prompt, "Working on it.", "rejected")


def test_a_follow_up_keeps_the_size_of_its_task() -> None:
    assert classify_task(BIG).tier == "complex" and classify_task(ml.CONTINUE_PROMPT).tier != "complex"
    for follow_up in (ml.CONTINUE_PROMPT, "làm đi", "OK", "continue"):
        assert size_of(follow_up, [_turn(BIG)]) == "complex"
    assert size_of(ml.CONTINUE_PROMPT, [_turn(BIG), _turn(ml.CONTINUE_PROMPT)]) == "complex"


def test_a_new_request_has_its_own_size() -> None:
    assert size_of("fix the typo in README", [_turn(BIG)]) == classify_task("fix the typo in README").tier
    assert size_of("continue", []) == classify_task("continue").tier
    assert size_of("", [_turn(BIG)]) == "routine"


def test_a_task_the_model_called_too_hard_is_big_from_then_on() -> None:
    small = "format the report like the sample"
    climbed = ml.escalation_prompt(small, "haiku", "model asked: many documents")
    assert classify_task(small).tier != "complex"
    turns = [_turn(small), _turn(climbed)]
    assert size_of(climbed, [_turn(small)]) == "complex"
    for follow_up in (ml.CONTINUE_PROMPT, "làm tiếp"):
        assert size_of(follow_up, turns) == "complex"
    assert size_of(ml.CONTINUE_PROMPT, [*turns, _turn(ml.CONTINUE_PROMPT)]) == "complex"


def test_a_request_after_a_climbed_one_has_its_own_size() -> None:
    small = "fix the typo in README"
    before = [_turn("format the report"), _turn(ml.escalation_prompt("format the report", "haiku", "stuck"))]
    assert size_of(small, before) == classify_task(small).tier != "complex"
    assert size_of(ml.CONTINUE_PROMPT, [*before, _turn(small)]) == classify_task(small).tier


def test_the_call_cap_goes_by_size_unless_the_user_set_one(tmp_path) -> None:
    on = ml.LadderSettings(enabled=True)
    assert [ml.plan_turn(on, t, "claude").max_model_calls for t in ml.TIERS] == [15, 40, 40]
    assert ml.plan_turn(replace(on, max_model_calls=9), "complex", "claude").max_model_calls == 9
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path))
    fp = ml.save_ladder(store, tmp_path, "c", replace(on, max_model_calls=20))
    assert ml.load_ladder(store, tmp_path, "c").max_model_calls == 20
    fp.write_text(json.dumps({"enabled": True, "max_model_calls": 15}), encoding="utf-8")  # saved with the old default
    assert ml.load_ladder(store, tmp_path, "c").max_model_calls is None


def test_a_chat_saved_with_the_old_token_cap_gets_the_new_one(tmp_path) -> None:
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path))
    on = ml.LadderSettings(enabled=True)
    for saved, want in ((120_000, 300_000), (90_000, 90_000)):  # 90,000 is the user's own choice
        ml.save_ladder(store, tmp_path, "c", replace(on, caps={**ml.DEFAULT_CAPS, "routine": saved}))
        assert ml.load_ladder(store, tmp_path, "c").caps["routine"] == want


def test_the_ladder_names_its_call_caps() -> None:
    on = ml.LadderSettings(enabled=True)
    assert "15/40/40" in ml.format_settings(on)
