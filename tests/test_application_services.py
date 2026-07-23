"""Tests for the versioned RAT execution application boundary."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from rat.application import RatApplication
from rat.execution_contracts import ExecutionEvent, ExecutionRequest, ExecutionResponse


def test_request_validation_covers_operation_requirements(tmp_path):
    with pytest.raises(ValueError, match="chat_turn requires"):
        ExecutionRequest("chat_turn", "hello", tmp_path).validate()
    with pytest.raises(ValueError, match="at least two"):
        ExecutionRequest("race", "hello", tmp_path, race_agents=("claude",)).validate()
    with pytest.raises(ValueError, match="required"):
        ExecutionRequest("single", "  ", tmp_path).validate()


def test_contract_envelopes_are_versioned():
    event = ExecutionEvent("progress", {"phase": "running"})
    response = ExecutionResponse("single", True, {"winner": {"agent": "claude"}})
    assert event.to_dict()["schema"] == "rat.execution-event/1"
    assert event.to_dict()["data"]["phase"] == "running"
    assert response.to_dict()["schema"] == "rat.execution/1"


def test_chat_turn_dispatches_through_engine_and_normalizes_callbacks(tmp_path):
    engine = Mock()
    outcome = SimpleNamespace(
        task_id="task-1",
        result=SimpleNamespace(agent_name="claude", agent_version="1", exit_code=0,
                               wall_seconds=1.2, tokens=10, diff=""),
        verdict=SimpleNamespace(status="verified", unsupported_claims=[]),
        response_text="done", worktree_path=None, worktree_branch=None, flow=None,
    )
    engine.execute_chat_turn.return_value = outcome
    app = RatApplication(engine)
    events = []
    request = ExecutionRequest("chat_turn", "hello", tmp_path, chat_id="chat-1",
                               state=object(), pinned_agent="claude")
    response = app.execute(request, on_event=events.append)
    assert response.ok and response.operation == "chat_turn"
    assert response.payload["outcome"]["task_id"] == "task-1"
    engine.execute_chat_turn.assert_called_once()
    engine.execute_chat_turn.call_args.kwargs["on_delta"]("hello")
    assert events[-1].type == "delta"
    assert events[-1].to_dict()["data"] == {"text": "hello"}


def test_application_rejects_missing_workspace(tmp_path):
    app = RatApplication(Mock())
    request = ExecutionRequest("single", "hello", tmp_path / "missing")
    with pytest.raises(ValueError, match="Workspace does not exist"):
        app.execute(request)

def _outcome(task_id="task-1"):
    return SimpleNamespace(
        task_id=task_id,
        result=SimpleNamespace(agent_name="claude", agent_version="1", exit_code=0,
                               wall_seconds=1.0, tokens=12, diff=""),
        verdict=SimpleNamespace(status="verified", unsupported_claims=[]),
        response_text="completed", worktree_path=None, worktree_branch=None, flow=None,
    )


def test_single_task_uses_facade_dispatch_and_legacy_json_shape(tmp_path):
    engine = Mock()
    engine.choose_agent.return_value = SimpleNamespace(agent="claude", triaged_local=False)
    engine.execute_once.return_value = _outcome()
    response = RatApplication(engine).execute(
        ExecutionRequest("single", "implement feature", tmp_path, pinned_agent="claude")
    )
    assert response.ok
    assert response.payload["schema"] == "rat.execution/1"
    assert response.payload["winner"]["agent"] == "claude"
    engine.execute_once.assert_called_once()


def test_race_task_uses_engine_race_and_emits_versioned_progress(tmp_path):
    engine = Mock()
    winner = _outcome()
    def race(agents, prompt, workdir, on_event=None, **kwargs):
        on_event({"phase": "running", "lane": "claude"})
        return [winner], winner
    engine.execute_race.side_effect = race
    events = []
    response = RatApplication(engine).execute(
        ExecutionRequest("race", "compare approaches", tmp_path, race_agents=("claude", "ollama")),
        on_event=events.append,
    )
    assert response.payload["mode"] == "race"
    assert events[0].schema == "rat.execution-event/1"
    assert events[0].data == {"phase": "running", "lane": "claude"}
