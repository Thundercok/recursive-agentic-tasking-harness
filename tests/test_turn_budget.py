"""turn_budget: the spend knobs and reset rules that used to live inside engine.py."""
from __future__ import annotations

import pytest

from rat import turn_budget as tb


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in ("RAT_CLAUDE_DEFAULT_MODEL", "RAT_CLAUDE_DEFAULT_EFFORT", "RAT_LOOP_TOKEN_BUDGET",
                 "RAT_CAP_RESET", "RAT_FAIL_STREAK", "X_SWITCH", "X_INT"):
        monkeypatch.delenv(name, raising=False)


def test_env_on_defaults_on_and_reads_off_words(monkeypatch) -> None:
    assert tb.env_on("X_SWITCH")
    for off in ("0", "false", "No", " OFF "):
        monkeypatch.setenv("X_SWITCH", off)
        assert not tb.env_on("X_SWITCH")
    monkeypatch.setenv("X_SWITCH", "1")
    assert tb.env_on("X_SWITCH")


def test_env_int_falls_back_on_bad_values(monkeypatch) -> None:
    assert tb.env_int("X_INT", 5) == 5
    monkeypatch.setenv("X_INT", "9")
    assert tb.env_int("X_INT", 5) == 9
    monkeypatch.setenv("X_INT", "nine")
    assert tb.env_int("X_INT", 5) == 5


def test_default_model_and_effort(monkeypatch) -> None:
    assert tb.claude_default_model() == "sonnet"
    assert tb.claude_default_effort() == "medium"
    for cli in ("", "cli", "default"):
        monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", cli)
        monkeypatch.setenv("RAT_CLAUDE_DEFAULT_EFFORT", cli)
        assert tb.claude_default_model() is None
        assert tb.claude_default_effort() is None
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", "opus")
    monkeypatch.setenv("RAT_CLAUDE_DEFAULT_EFFORT", "high")
    assert tb.claude_default_model() == "opus"
    assert tb.claude_default_effort() == "high"


def test_loop_token_budget(monkeypatch) -> None:
    assert tb.loop_token_budget() == 400_000
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "1000")
    assert tb.loop_token_budget() == 1000
    monkeypatch.setenv("RAT_LOOP_TOKEN_BUDGET", "lots")
    assert tb.loop_token_budget() == 400_000


def test_cap_reset_only_on_a_stateful_uncancelled_cap_stop(monkeypatch) -> None:
    assert tb.cap_reset_due("turn_cap", stateful=True, cancelled=False)
    assert not tb.cap_reset_due("turn_cap", stateful=False, cancelled=False)
    assert not tb.cap_reset_due("turn_cap", stateful=True, cancelled=True)
    assert not tb.cap_reset_due("", stateful=True, cancelled=False)
    monkeypatch.setenv("RAT_CAP_RESET", "0")
    assert not tb.cap_reset_due("turn_cap", stateful=True, cancelled=False)


def test_fail_streak_resets_on_the_third_failure_and_restarts_the_count(monkeypatch) -> None:
    streaks = tb.FailStreaks()
    assert [streaks.note("k", True) for _ in range(3)] == [False, False, True]
    assert [streaks.note("k", True) for _ in range(3)] == [False, False, True]  # counter restarted


def test_a_good_turn_clears_the_streak_and_keys_are_independent() -> None:
    streaks = tb.FailStreaks()
    streaks.note("a", True)
    streaks.note("a", True)
    assert not streaks.note("a", False)
    assert not streaks.note("a", True)
    assert not streaks.note("a", True)  # two failures since the good turn, not three
    streaks.note("b", True)
    assert streaks.count("b") == 1


def test_fail_streak_limit_is_configurable_and_zero_disables(monkeypatch) -> None:
    monkeypatch.setenv("RAT_FAIL_STREAK", "2")
    streaks = tb.FailStreaks()
    assert [streaks.note("k", True) for _ in range(2)] == [False, True]
    monkeypatch.setenv("RAT_FAIL_STREAK", "0")
    assert not any(streaks.note("k", True) for _ in range(10))


def test_turn_failed_means_nonzero_exit_or_rejected_verdict() -> None:
    assert tb.turn_failed(1, "ok")
    assert not tb.turn_failed(0, "low")  # unsupported-claim flag on a clean exit is not a failure
    assert tb.turn_failed(0, "rejected")
    assert not tb.turn_failed(0, "ok")


def test_streak_survives_a_restart(tmp_path) -> None:
    f = tmp_path / "fail_streaks.json"
    first = tb.FailStreaks(f)
    first.note("k", True)
    first.note("k", True)
    second = tb.FailStreaks(f)  # new process
    assert second.count("k") == 2
    assert second.note("k", True)  # the third failure in a row still trips it
    assert tb.FailStreaks(f).count("k") == 0


def test_damaged_streak_file_starts_from_zero(tmp_path) -> None:
    f = tmp_path / "fail_streaks.json"
    f.write_text("not json")
    assert tb.FailStreaks(f).count("k") == 0


def test_a_cap_stop_is_not_a_failed_turn() -> None:
    assert not tb.turn_failed(1, "rejected", "turn_cap")  # cut off at the cap, not wrong
    assert tb.turn_failed(1, "rejected", "")
