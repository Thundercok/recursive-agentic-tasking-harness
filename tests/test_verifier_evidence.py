"""The verifier checks claims against evidence the agent did not write. In stream-JSON lanes stdout also carries the
agent's own reply, so "12 passed" in the reply used to prove the tests passed and every number found itself."""
from __future__ import annotations

import json

from rat.adapters.base import AgentResult
from rat.verifier import evidence_log, verify_result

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
    # Non-Ollama plain-text lanes (e.g. codex) have no tool output to separate out, so stdout stays the evidence.
    assert verify_result(_result(CLAIM, CLAIM)).status == "verified"


def test_ollama_stdout_cannot_prove_its_own_claims() -> None:
    assert evidence_log(CLAIM, agent_name="ollama") == ""
    res = AgentResult(stdout=CLAIM, stderr="", exit_code=0, diff="", reported_claims=[CLAIM], agent_name="ollama")
    rep = verify_result(res)
    assert rep.status == "low"
    assert rep.unsupported_claims == [f"test_claim_no_evidence: {CLAIM}", f"number_not_in_raw_log(12): {CLAIM}"]


def test_ollama_api_tool_trace_proves_backed_claim() -> None:
    trace = "[tool:run_command step=1 status=ok]\nexit=0\n12 passed in 0.2s"
    ver = "ollama-api (qwen3:4b-instruct)"
    assert evidence_log(trace, agent_name="ollama", agent_version=ver) == trace
    assert evidence_log(trace, agent_name="ollama", agent_version="0.6.0 (qwen3:4b-instruct)") == ""
    res = AgentResult(
        stdout=trace,
        stderr="",
        exit_code=0,
        diff="",
        reported_claims=[CLAIM],
        agent_name="ollama",
        agent_version=ver,
    )
    rep = verify_result(res)
    assert rep.status == "verified", rep.unsupported_claims


def test_unbacked_git_ci_and_deploy_claims_are_flagged() -> None:
    claims = [
        "I committed and pushed the fix to main.",
        "CI checks passed on GitHub Actions.",
        "Deployed to production successfully.",
    ]
    res = AgentResult(stdout="\n".join(claims), stderr="", exit_code=0, diff="", reported_claims=claims, agent_name="ollama")
    rep = verify_result(res)
    assert rep.status == "low"
    assert rep.checks["external_actions_in_raw"] is False
    assert any(c.startswith("git_action_no_evidence:") for c in rep.unsupported_claims)
    assert any(c.startswith("ci_claim_no_evidence:") for c in rep.unsupported_claims)
    assert any(c.startswith("deploy_claim_no_evidence:") for c in rep.unsupported_claims)


def test_external_action_claims_pass_with_raw_evidence() -> None:
    tool_out = "[main abc1234] fix bug\nAll checks have passed\nSuccessfully deployed to staging"
    claims = [
        "I committed the fix.",
        "All checks passed.",
        "Deployed to staging.",
    ]
    rep = verify_result(_result(_agy_stream(tool_out, "\n".join(claims)), "\n".join(claims)))
    assert rep.status == "verified", rep.unsupported_claims
    assert rep.checks["external_actions_in_raw"] is True


def test_negated_and_advisory_external_actions_are_not_flagged() -> None:
    claims = [
        "I did not push or commit anything.",
        "You should commit and deploy after review.",
    ]
    res = AgentResult(stdout="", stderr="", exit_code=0, diff="", reported_claims=claims, agent_name="ollama")
    rep = verify_result(res)
    assert rep.status == "verified", rep.unsupported_claims


def test_mixed_negation_still_flags_claimed_action() -> None:
    claims = ["I committed the fix, not pushed it."]
    res = AgentResult(stdout="", stderr="", exit_code=0, diff="", reported_claims=claims, agent_name="ollama")
    rep = verify_result(res)
    assert rep.status == "low"
    assert rep.unsupported_claims == ["git_action_no_evidence: I committed the fix, not pushed it."]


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
