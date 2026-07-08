"""The verifier checks claims against evidence the agent did not write. In stream-JSON lanes stdout also carries the
agent's own reply, so "12 passed" in the reply used to prove the tests passed and every number found itself."""
from __future__ import annotations

import json

from agent_p_core.adapters.base import AgentResult
from agent_p_core.verifier import evidence_log, verify_result

CLAIM = "All tests pass: 12 passed"


def _agy_stream(tool_output: str, reply: str) -> str:
    return "\n".join(json.dumps(e) for e in [
        {"event": "init", "conversation_id": "c1"},
        {"event": "step_update", "step_update": {"step_type": "tool", "state": "DONE", "tool_name": "run_command",
                                                 "tool_info": {"parameters": {"CommandLine": "pytest -q"}, "output": tool_output}}},
        {"event": "step_update", "step_update": {"step_type": "agent_response", "text_delta": reply}},
        {"event": "result", "result": {"status": "SUCCESS", "response": reply}},
    ])


def _claude_stream(tool_output: str, reply: str) -> str:
    return "\n".join(json.dumps(e) for e in [
        {"type": "system", "subtype": "init", "session_id": "s1"},
        {"type": "assistant", "message": {"content": [{"type": "text", "text": reply}]}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "content": tool_output}]}},
        {"type": "result", "subtype": "success", "result": reply},
    ])


def _result(stdout: str, reply: str) -> AgentResult:
    return AgentResult(stdout=stdout, stderr="", exit_code=0, diff="", reported_claims=reply.splitlines())


def test_agy_reply_cannot_prove_its_own_test_claim() -> None:
    rep = verify_result(_result(_agy_stream("ok", CLAIM), CLAIM))
    assert rep.unsupported_claims == [f"test_claim_no_evidence: {CLAIM}", f"number_not_in_raw_log(12): {CLAIM}"]


def test_agy_tool_output_still_proves_a_test_claim() -> None:
    rep = verify_result(_result(_agy_stream("12 passed in 0.2s", CLAIM), CLAIM))
    assert rep.status == "verified", rep.unsupported_claims


def test_claude_reply_cannot_prove_its_own_test_claim() -> None:
    rep = verify_result(_result(_claude_stream("ok", CLAIM), CLAIM))
    assert rep.unsupported_claims == [f"test_claim_no_evidence: {CLAIM}", f"number_not_in_raw_log(12): {CLAIM}"]


def test_claude_tool_result_still_proves_a_test_claim() -> None:
    rep = verify_result(_result(_claude_stream("12 passed", CLAIM), CLAIM))
    assert rep.status == "verified", rep.unsupported_claims


def test_one_object_json_reply_is_not_evidence() -> None:
    assert evidence_log(json.dumps({"response": CLAIM, "usage": {"total_tokens": 9}})) == ""


def test_plain_text_lanes_are_checked_as_before() -> None:
    # Ollama and codex print plain text; there is no tool output to separate out, so stdout stays the evidence.
    assert verify_result(_result(CLAIM, CLAIM)).status == "verified"


def test_agy_reply_cannot_back_its_own_numbers() -> None:
    rep = verify_result(_result(_agy_stream("ok", "Fixed 3 bugs"), "Fixed 3 bugs"))
    assert rep.status == "low"
    assert rep.unsupported_claims == ["number_not_in_raw_log(3): Fixed 3 bugs"]


def test_claude_reply_cannot_back_its_own_numbers() -> None:
    assert verify_result(_result(_claude_stream("ok", "Fixed 3 bugs"), "Fixed 3 bugs")).status == "low"


def test_numbers_from_tool_output_count() -> None:
    assert verify_result(_result(_agy_stream("found 715 rows", "There are 715 rows"), "There are 715 rows")).status == "verified"


def test_numbers_from_the_prompt_count() -> None:
    # "id 2038" came from the user; repeating it back is not an unbacked claim.
    res = _result(_agy_stream("ok", "Picking up id 2038"), "Picking up id 2038")
    assert verify_result(res, prompt="continue with id 2038").status == "verified"
