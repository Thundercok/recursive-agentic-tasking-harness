"""Unit tests for the shared AgyStreamReducer and cross-lane ToolLoopGuard."""
from __future__ import annotations

import json
import logging
from pathlib import Path

from rat.adapters.agy import MODEL_CALL_WARN_AT, AgyStreamReducer
from rat.adapters.base import Budget, ToolLoopGuard, tool_loop_limit
from rat.tool_loop import ModelReply, ToolCall, run_tool_loop


def test_reducer_cache_fallback_and_warm_offsets(tmp_path: Path) -> None:
    r = AgyStreamReducer(
        prompt="hi",
        workdir=tmp_path,
        budget=Budget(),
        t0=0.0,
        prev_cum_tokens=1_000,
        prev_cum_cache_read=400,
    )
    assert r.feed_event({
        "event": "step_update",
        "step_update": {
            "step_type": "agent_response",
            "usage": {"input_tokens": 100, "output_tokens": 50, "cache_read_tokens": 200},
            "text_delta": "ok",
        },
    }) == "continue"
    assert r.feed_event({
        "event": "result",
        "result": {"response": "ok", "usage": {"total_tokens": 1_350}},
    }) == "done"
    s = r.finalize()
    assert s.tokens == 350
    assert s.cache_read_tokens == 200
    assert s.uncached_tokens == 150
    assert s.new_cum_tokens == 1_350
    assert s.new_cum_cache_read == 400


def test_reducer_burn_estimate_includes_step_overhead_on_text_delta(tmp_path: Path) -> None:
    seen: list[tuple[int, bool, int]] = []
    r = AgyStreamReducer(
        prompt="x",
        workdir=tmp_path,
        budget=Budget(),
        t0=0.0,
        base_ctx_tokens=16_000,
        on_progress=lambda tok, exact, step: seen.append((tok, exact, step)),
    )
    r.feed_event({
        "event": "step_update",
        "step_update": {"step_type": "tool", "tool_name": "read_file", "state": "ACTIVE", "tool_info": {"parameters": {"Path": "a.py"}}},
    })
    r.feed_event({
        "event": "step_update",
        "step_update": {"step_type": "agent_response", "text_delta": "abcd"},
    })
    assert len(seen) == 2
    assert seen[0] == (16_000 + 3_500, False, 1)
    assert seen[1] == (16_000 + 3_500 + 1, False, 1)


def test_reducer_sets_result_error_and_warns_at_model_call_limit(tmp_path: Path, caplog) -> None:
    r = AgyStreamReducer(prompt="x", workdir=tmp_path, budget=Budget(), t0=0.0)
    with caplog.at_level(logging.WARNING, logger="rat.adapters.agy"):
        for _ in range(MODEL_CALL_WARN_AT):
            r.feed_event({
                "event": "step_update",
                "step_update": {"step_type": "agent_response", "usage": {"input_tokens": 10, "output_tokens": 5}},
            })
    assert any(f"reached {MODEL_CALL_WARN_AT} model calls" in rec.message for rec in caplog.records)
    assert r.feed_event({"event": "result", "result": {"status": "ERROR", "response": "boom"}}) == "done"
    assert r.finalize().result_error is True


def test_reducer_loop_guard_counts_only_active_tool_steps(tmp_path: Path) -> None:
    r = AgyStreamReducer(
        prompt="x",
        workdir=tmp_path,
        budget=Budget(),
        t0=0.0,
        loop_guard=ToolLoopGuard(limit=3),
    )
    ev_active = {"event": "step_update", "step_update": {"step_type": "tool", "tool_name": "read_file", "state": "ACTIVE", "tool_info": {"parameters": {"Path": "a.py"}}}}
    ev_done = {"event": "step_update", "step_update": {"step_type": "tool", "tool_name": "read_file", "state": "DONE", "tool_info": {"parameters": {"Path": "a.py"}}}}
    assert r.feed_event(ev_active) == "continue"
    assert r.feed_event(ev_done) == "continue"
    assert r.feed_event(ev_active) == "continue"
    assert r.feed_event(ev_done) == "continue"
    assert r.feed_event(ev_active) == "stop"
    s = r.finalize()
    assert s.stopped_reason == "loop_guard"
    assert "read_file" in s.stopped_detail
    assert "3×" in s.stopped_detail


def test_tool_loop_limit_precedence(monkeypatch) -> None:
    monkeypatch.delenv("RAT_CLAUDE_LOOP_LIMIT", raising=False)
    monkeypatch.delenv("RAT_LOOP_LIMIT", raising=False)
    assert tool_loop_limit("RAT_CLAUDE_LOOP_LIMIT") == 4
    monkeypatch.setenv("RAT_LOOP_LIMIT", "5")
    assert tool_loop_limit("RAT_CLAUDE_LOOP_LIMIT") == 5
    monkeypatch.setenv("RAT_CLAUDE_LOOP_LIMIT", "2")
    assert tool_loop_limit("RAT_CLAUDE_LOOP_LIMIT") == 2


def test_run_tool_loop_stops_on_repeated_identical_call(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_LOOP_LIMIT", "3")
    target = tmp_path / "note.txt"
    target.write_text("hello\n", encoding="utf-8")

    def _call(_messages, _tools) -> ModelReply:
        return ModelReply(
            tool_calls=[ToolCall(name="read_file", arguments={"path": "note.txt"})],
            tokens=10,
        )

    res = run_tool_loop("loop", tmp_path, Budget(max_steps=10, max_seconds=10), _call)
    assert res.stopped_reason == "loop_guard"
    assert "read_file" in res.stopped_detail
    assert "3×" in res.stopped_detail
    assert len(res.trace) == 2
    assert json.loads(json.dumps(res.trace[0].arguments)) == {"path": "note.txt"}
