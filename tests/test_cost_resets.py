"""/cost resets: join resets.jsonl to the run log by task_id."""
from __future__ import annotations

from rat.cost_report import format_resets, summarize_resets
from rat.reset_log import append_reset, read_resets
from rat.runlog import RunLogEntry


def _e(tid: str, agent: str, usd: float | None) -> RunLogEntry:
    return RunLogEntry(task_id=tid, agent=agent, version="", budget={}, tokens=None, seconds=0, verdict="verified",
                       raw_log_paths=[], cost_usd=usd)


def test_next_run_of_the_same_lane_is_compared_with_the_trigger() -> None:
    runs = [_e("a", "claude", 1.0), _e("b", "ollama", None), _e("c", "claude", 0.2), _e("d", "claude", 0.6)]
    s = summarize_resets(runs, [{"task_id": "a", "reason": "turn_cap"}, {"task_id": "zz", "reason": "turn_cap"}])
    v = s["turn_cap"]
    assert v["n"] == 1 and v["trigger"] == 1.0 and v["next"] == 0.2
    assert abs(v["base"] - 0.6) < 1e-9


def test_unpriced_runs_give_na_and_empty_log_says_so(tmp_path) -> None:
    s = summarize_resets([_e("a", "gemini", None)], [{"task_id": "a", "reason": "fail_streak"}])
    assert "n/a" in format_resets(s)
    assert "no resets logged" in format_resets({})
    assert read_resets(tmp_path / "missing.jsonl") == []


def test_round_trip_through_the_file(tmp_path) -> None:
    f = tmp_path / "r.jsonl"
    append_reset(f, task_id="a", agent="claude", chat_key="k", reason="fail_streak")
    assert read_resets(f)[0]["reason"] == "fail_streak"


def test_next_run_stays_in_the_same_chat_when_rows_carry_a_chat_key() -> None:
    def e(tid, usd, chat):
        x = _e(tid, "claude", usd)
        return RunLogEntry(**{**x.__dict__, "chat_key": chat})
    runs = [e("a", 1.0, "p:one"), e("b", 0.9, "p:two"), e("c", 0.3, "p:one")]
    v = summarize_resets(runs, [{"task_id": "a", "reason": "turn_cap"}])["turn_cap"]
    assert v["next"] == 0.3
