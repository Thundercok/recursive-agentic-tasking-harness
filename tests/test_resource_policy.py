"""Resource-aware execution: simple work avoids premium lanes, stale quota is not trusted, escalation and retries are
bounded, compaction keeps decisions, model switches keep the chat, and the run log tells actual from estimated tokens.

Model calls are stubbed. Nothing here measures provider tokens; the numbers in the benchmark test are routing counts.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import engine as engine_mod
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.efficiency import format_report, summarize
from rat.engine import WakeupEngine
from rat.outcomes import RuntimeStatus, TurnOutcome
from rat.resource_policy import classify_task, quota_trust, skips_in_default_pass
from rat.rolling_summary import SUMMARY_CAP, fold_turns
from rat.runlog import RunLogEntry, append_entry, read_entries
from rat.store import SessionTurn
from rat.verifier import verify_result

LIGHT = "what is a closure?"
ROUTINE = "add retry handling to the HTTP client"
TINY_REPO = "fix the typo in README.md"
COMPLEX = "refactor the auth module across the codebase"


def _rt(name, *, healthy=True, trust="fresh", age=None, d7=None, note="ready", available=True):
    return RuntimeStatus(name, available, f"/bin/{name}", healthy, note, d7_rem=d7,
                         quota_source="exact" if d7 is not None else "none",
                         quota_age_seconds=age, quota_trust=trust)


def _fleet(claude_trust="fresh", claude_age=60):
    """Claude and local available; the agy lanes are not installed, so the default order reaches claude first."""
    return (
        _rt("agy-claude", available=False, healthy=False),
        _rt("agy-gemini", available=False, healthy=False),
        _rt("agy-orch", available=False, healthy=False),
        _rt("claude", trust=claude_trust, age=claude_age, d7=40.0),
        _rt("ollama", trust="unlimited"),
    )


def _engine(tmp_path: Path, runtimes=None) -> WakeupEngine:
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    if runtimes is not None:
        eng.probe_runtimes = lambda: runtimes  # type: ignore[method-assign]
    return eng


def _result(agent: str, text: str, code: int = 0, tokens: int | None = None, diff: str = "") -> AgentResult:
    return AgentResult(stdout=text, stderr="", exit_code=code, diff=diff, reported_claims=[text] if text else [],
                       tokens=tokens, agent_name=agent, agent_version="test", response_text=text)


def _outcome(agent: str, text: str, code: int = 0, tokens: int | None = None) -> TurnOutcome:
    res = _result(agent, text, code, tokens)
    return TurnOutcome("t", res, verify_result(res, prompt="q"), Path("/tmp/none.json"), text)


# ── 1. Simple tasks avoid premium calls ───────────────────────────────────────

def test_light_question_goes_local_and_never_touches_premium(tmp_path: Path) -> None:
    eng = _engine(tmp_path, _fleet())
    decision = eng.choose_agent(prompt=LIGHT)
    assert decision.agent == "ollama"
    assert decision.triaged_local and decision.task_tier == "light"


def test_stale_claude_is_passed_over_for_routine_work(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_RESOURCE_POLICY", "1")
    eng = _engine(tmp_path, _fleet(claude_trust="stale", claude_age=50_000))
    decision = eng.choose_agent(prompt=ROUTINE)
    assert decision.agent == "ollama"
    assert any(n.startswith("claude passed over") for n in decision.policy_notes)


def test_policy_off_restores_the_old_route(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_RESOURCE_POLICY", "0")
    eng = _engine(tmp_path, _fleet(claude_trust="stale", claude_age=50_000))
    decision = eng.choose_agent(prompt=ROUTINE)
    assert decision.agent == "claude" and decision.policy_notes == ()


# ── 2. Complex tasks can still escalate to premium ────────────────────────────

def test_complex_work_keeps_premium_even_with_stale_quota(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_RESOURCE_POLICY", "1")
    eng = _engine(tmp_path, _fleet(claude_trust="stale", claude_age=50_000))
    decision = eng.choose_agent(prompt=COMPLEX)
    assert decision.agent == "claude" and decision.task_tier == "complex"


def test_pinned_lane_is_never_overridden_by_policy(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_RESOURCE_POLICY", "1")
    eng = _engine(tmp_path, _fleet(claude_trust="stale", claude_age=50_000))
    assert eng.choose_agent(prompt=ROUTINE, preferred="claude").agent == "claude"


# ── 3. Stale or missing quota is handled safely ───────────────────────────────

def test_stale_snapshot_still_serves_when_nothing_else_is_available(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_RESOURCE_POLICY", "1")
    runtimes = (_rt("claude", trust="stale", age=50_000, d7=40.0),)
    decision = _engine(tmp_path, runtimes).choose_agent(prompt=ROUTINE)
    assert decision.agent == "claude"  # fallback: a stale reading delays nothing, it only loses priority


def test_unknown_quota_routes_as_before(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_RESOURCE_POLICY", "1")
    decision = _engine(tmp_path, _fleet(claude_trust="unknown", claude_age=None)).choose_agent(prompt=ROUTINE)
    assert decision.agent == "claude" and decision.policy_notes == ()


@pytest.mark.parametrize("pool, source, age, nums, want", [
    ("claude", "exact", 60, True, "fresh"),
    ("claude", "exact", 13 * 3600, True, "stale"),
    ("claude", "exact", None, True, "unknown"),       # no timestamp: not assumed current
    ("claude", "exact", 60, False, "unknown"),        # no numbers: unavailable, not zero
    ("agy", "estimated", 3 * 86400, True, "estimated"),
    ("agy", "estimated", 8 * 86400, True, "stale"),
    ("", "unlimited", None, False, "unlimited"),
])
def test_quota_trust_distinguishes_unknown_from_stale(pool, source, age, nums, want) -> None:
    assert quota_trust(pool, source, age, nums) == want


def test_only_stale_non_complex_lanes_are_passed_over() -> None:
    assert skips_in_default_pass("stale", "routine") and skips_in_default_pass("stale", "light")
    assert not skips_in_default_pass("stale", "complex")
    assert not skips_in_default_pass("unknown", "routine")


def test_probe_marks_an_old_claude_snapshot_stale(tmp_path: Path, monkeypatch) -> None:
    from rat import probe

    monkeypatch.setattr(probe.shutil, "which", lambda name: "/bin/claude" if name == "claude" else None)
    cfg = WakeupConfig(state_dir=tmp_path / "state")
    cfg.state_dir.mkdir(parents=True)
    store = SimpleNamespace(read_claude_limits=lambda: (90.0, 60.0), read_agy_limits=lambda: {},
                            effective_agy_quota=lambda lane: (None, None))

    def trust_for(updated_at: int) -> str:
        cfg.claude_limits_file.write_text(json.dumps({"five_hour_used": 10, "seven_day_used": 40,
                                                      "updated_at": updated_at}))
        rows = {r.name: r for r in probe.probe_runtimes(cfg, store)}
        return rows["claude"].quota_trust

    assert trust_for(int(time.time())) == "fresh"
    assert trust_for(int(time.time()) - 13 * 3600) == "stale"


# ── 4. Failed delegation cannot retry forever ─────────────────────────────────

def test_low_confidence_local_escalates_exactly_once(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr("shutil.which", lambda *a, **k: None)  # no background ollama threads
    eng = _engine(tmp_path, _fleet())
    calls: list[str] = []

    def fake_execute_once(agent, prompt, workdir, **kw):
        calls.append(agent)
        if agent == "ollama":
            return _outcome("ollama", "I'm not sure, please provide the file.")
        return _outcome(agent, "cloud failed", code=1)  # the cloud lane fails too

    monkeypatch.setattr(eng, "execute_once", fake_execute_once)
    out = eng._execute_chat_turn(LIGHT, tmp_path, "c", eng.store.load_state())
    assert calls == ["ollama", "claude"]  # one local call, one escalation, no further retries
    assert out.escalated_from is None  # the cloud run failed, so the local answer stands


def test_escalation_roles_and_turn_ids_are_recorded(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr("shutil.which", lambda *a, **k: None)
    eng = _engine(tmp_path, _fleet())
    roles: list[tuple[str, str]] = []

    def fake_execute_once(agent, prompt, workdir, **kw):
        meta = kw["call_meta"]
        roles.append((meta["role"], meta["turn_id"]))
        text = "I'm not sure, please provide the file." if agent == "ollama" else "answer from claude"
        return _outcome(agent, text, tokens=500 if agent == "claude" else None)

    monkeypatch.setattr(eng, "execute_once", fake_execute_once)
    out = eng._execute_chat_turn(LIGHT, tmp_path, "c", eng.store.load_state())
    assert [r for r, _ in roles] == ["primary", "escalation"]
    assert roles[0][1] == roles[1][1]  # one turn id links both calls
    assert out.escalated_from == "ollama"


# ── 5. Model switches keep the conversation ───────────────────────────────────

def test_switching_lanes_keeps_earlier_decisions_in_the_prompt(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr("shutil.which", lambda *a, **k: None)
    eng = _engine(tmp_path, _fleet())
    prompts: list[tuple[str, str]] = []

    def fake_execute_once(agent, prompt, workdir, **kw):
        prompts.append((agent, prompt))
        return _outcome(agent, f"ok from {agent}")

    monkeypatch.setattr(eng, "execute_once", fake_execute_once)
    state = eng.store.load_state()
    eng._execute_chat_turn("decided: use postgres, never sqlite", tmp_path, "c", state, pinned_agent="claude")
    eng._execute_chat_turn("continue with the schema", tmp_path, "c", state, pinned_agent="ollama")
    agent, second = prompts[1]
    assert agent == "ollama"
    assert "use postgres" in second and "never sqlite" in second


# ── 6. Compaction keeps decisions and constraints ─────────────────────────────

def _turn(prompt: str) -> SessionTurn:
    return SessionTurn.make(agent="claude", prompt=prompt, response="done", verdict="verified")


def test_compaction_keeps_early_decisions_when_old_chatter_overflows(monkeypatch) -> None:
    monkeypatch.setattr("shutil.which", lambda *a, **k: None)  # the fallback path, no model fold
    aged = [_turn("decided: store sessions as JSON, never pickle")]
    aged += [_turn(f"small follow-up question number {i} about formatting the output table") for i in range(60)]
    summary = fold_turns("", aged, local_model=None)
    assert "store sessions as JSON" in summary
    assert len(summary) <= SUMMARY_CAP
    assert summary.splitlines()[-1].startswith("- small follow-up")  # recent routine lines still kept


# ── 7. Records distinguish actual and estimated usage ─────────────────────────

class _FakeAdapter:
    def __init__(self, tokens):
        self._tokens = tokens

    def run(self, prompt, workdir, budget, **kw):
        return _result("claude", "a short answer", tokens=self._tokens)


def test_run_log_marks_provider_tokens_as_actual_and_others_as_estimated(tmp_path: Path, monkeypatch) -> None:
    eng = _engine(tmp_path)
    for tokens in (1234, None):
        monkeypatch.setattr(engine_mod, "get_adapter", lambda *a, _t=tokens, **k: _FakeAdapter(_t))
        eng.execute_once("claude", "hello there", tmp_path, use_worktree=False,
                         call_meta={"turn_id": "t1", "role": "primary", "route_reason": "auto (ready)",
                                    "task_tier": "routine", "quota_trust": "fresh"})
    rows = read_entries(eng.cfg.runlog_file)
    assert [r.token_source for r in rows] == ["actual", "none"]
    assert rows[0].tokens == 1234 and rows[1].tokens is None
    assert all(r.est_tokens and r.est_tokens > 0 and r.completed for r in rows)
    assert all(r.turn_id == "t1" and r.route_reason == "auto (ready)" for r in rows)


def test_old_run_log_rows_still_load_and_count_as_untracked(tmp_path: Path) -> None:
    log = tmp_path / "runlog.jsonl"
    log.write_text(json.dumps({"task_id": "old", "agent": "claude", "version": "1", "budget": {}, "tokens": 900,
                               "seconds": 2.0, "verdict": "verified", "raw_log_paths": [], "timestamp": "x"}) + "\n")
    append_entry(log, RunLogEntry("new", "ollama", "1", {}, None, 0.5, "verified", [], turn_id="t2", est_tokens=40,
                                  completed=True))
    rep = summarize(read_entries(log))
    assert rep.total_calls == 2 and rep.legacy_calls == 1 and rep.total_turns == 1
    assert rep.by_lane["claude"].actual_tokens == 900  # old rows only got an int from provider usage
    assert rep.by_lane["ollama"].actual_tokens == 0 and rep.by_lane["ollama"].completion_known == 1
    text = format_report(rep)
    assert "actual" in text and "estimated" in text and "ollama" in text
    claude_row = next(x for x in text.splitlines() if x.startswith("claude"))
    assert claude_row.split()[2] == "-"  # completion never recorded for claude, so no done%


# ── 8. Existing behaviour stays put ───────────────────────────────────────────

def test_existing_default_order_still_drives_routing_when_quota_is_fresh(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("RAT_RESOURCE_POLICY", "1")
    runtimes = (
        _rt("agy-claude", trust="estimated", d7=50.0, age=60),
        _rt("agy-gemini", trust="estimated", d7=50.0, age=60),
        _rt("agy-orch", trust="estimated", d7=50.0, age=60),
        _rt("claude", trust="fresh", d7=40.0, age=60),
        _rt("ollama", trust="unlimited"),
    )
    assert _engine(tmp_path, runtimes).choose_agent(prompt=ROUTINE).agent == "agy-claude"


def test_classification_tiers() -> None:
    assert classify_task(LIGHT).tier == "light"
    assert classify_task(TINY_REPO).tier == "light"
    assert classify_task("read rat/routing.py").tier == "light"
    assert classify_task(ROUTINE).tier == "routine"
    assert classify_task(COMPLEX).tier == "complex"
    assert classify_task("tối ưu kiến trúc khi chạy đồng thời nhiều model on-device").tier == "complex"
    assert classify_task("").tier == "light"


# ── Benchmark: premium calls with the policy on and off (routing counts, stubbed calls) ─

REPRESENTATIVE = [
    ("what is a closure?", "light"),
    ("summarize the release notes in one paragraph", "light"),
    ("fix the typo in README.md", "routine"),
    ("rename variable total to amount in utils.py", "routine"),
    ("add a --dry flag to the export command", "routine"),
    ("refactor the auth module across the codebase", "complex"),
    ("debug the race condition in the worker pool", "complex"),
]


def test_benchmark_policy_reduces_premium_routes_without_touching_complex(tmp_path: Path, monkeypatch) -> None:
    premium = {"claude", "agy-claude", "agy-gemini", "agy-orch"}
    counts = {}
    for policy in ("0", "1"):
        monkeypatch.setenv("RAT_RESOURCE_POLICY", policy)
        eng = _engine(tmp_path, _fleet(claude_trust="stale", claude_age=50_000))
        chosen = [eng.choose_agent(prompt=p).agent for p, _ in REPRESENTATIVE]
        counts[policy] = sum(1 for a in chosen if a in premium)
        if policy == "1":
            for (p, tier), a in zip(REPRESENTATIVE, chosen):
                if tier == "complex":
                    assert a == "claude", p
    # Off: every non-light task goes to claude (5 premium). On: only the complex ones do (2 premium).
    assert counts == {"0": 5, "1": 2}
