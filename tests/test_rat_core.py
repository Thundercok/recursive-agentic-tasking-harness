"""Unit tests for rat_core (worktree, runlog, verifier, schemas) — zero network calls."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import jsonschema
import pytest

from rat_core.adapters.base import AgentResult, Budget
from rat_core.adapters.codex import CodexAdapter
from rat_core.runlog import RunLogEntry, append_entry, read_entries
from rat_core.verifier import verify_result
from rat_core.vitals import estimate_tokens, inspect_antigravity_session, inspect_claude_session, inspect_session, is_correction
from rat_core.worktree import capture_diff, cleanup_worktree, create_worktree

ROOT = Path(__file__).resolve().parents[1]


def test_worktree_create_diff_and_cleanup(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-b", "main"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
    (repo / "hello.py").write_text("x = 1\n")
    subprocess.run(["git", "add", "hello.py"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)

    wt = create_worktree(repo, "task-001", parent_dir=tmp_path / "wts")
    assert wt.path.exists()
    (wt.path / "hello.py").write_text("x = 2\n")
    diff = capture_diff(wt.path)
    assert "hello.py" in diff and "+x = 2" in diff

    cleanup_worktree(wt)
    assert not wt.path.exists()
    # Original working tree untouched
    assert (repo / "hello.py").read_text() == "x = 1\n"


def test_runlog_append_only_and_read(tmp_path: Path) -> None:
    log_file = tmp_path / "runlog.jsonl"
    e1 = append_entry(
        log_file,
        RunLogEntry(
            task_id="t1",
            agent="fake",
            version="0.1",
            budget={"max_steps": 5, "max_seconds": 60, "max_tokens": 4000},
            tokens=120,
            seconds=1.2,
            verdict="verified",
            raw_log_paths=["logs/t1.txt"],
        ),
    )
    e2 = append_entry(
        log_file,
        RunLogEntry(
            task_id="t2",
            agent="fake",
            version="0.1",
            budget={"max_steps": 5, "max_seconds": 60, "max_tokens": 4000},
            tokens=None,
            seconds=2.5,
            verdict="rejected",
            raw_log_paths=["logs/t2.txt"],
        ),
    )
    rows = read_entries(log_file)
    assert len(rows) == 2
    assert rows[0].task_id == "t1" and rows[0].timestamp == e1.timestamp
    assert rows[1].task_id == "t2" and rows[1].verdict == "rejected"


def test_verifier_catches_false_all_tests_pass_claim() -> None:
    fake_lying = AgentResult(
        stdout="FAILED tests/test_math.py::test_add - AssertionError\n1 failed, 4 passed in 0.12s\n",
        stderr="",
        exit_code=1,
        diff="diff --git a/foo.py b/foo.py\n--- a/foo.py\n+++ b/foo.py\n@@ -1 +1 @@\n-a\n+b\n",
        reported_claims=["All tests pass (5 passed) after editing foo.py"],
        agent_name="fake",
        agent_version="0.1",
    )
    rep = verify_result(fake_lying)
    assert rep.status == "rejected"
    assert rep.checks["tests_passed_in_raw"] is False
    assert any("test_claim_contradicted" in u for u in rep.unsupported_claims)
    assert any("number_not_in_raw_log(5)" in u for u in rep.unsupported_claims)


def test_verifier_passes_grounded_claims_and_flags_missing_diff_file() -> None:
    good = AgentResult(
        stdout="5 passed in 0.10s\n",
        stderr="",
        exit_code=0,
        diff="diff --git a/rat_core/verifier.py b/rat_core/verifier.py\n+++ b/rat_core/verifier.py\n",
        reported_claims=["All tests pass with 5 passed after updating rat_core/verifier.py"],
    )
    rep_good = verify_result(good)
    assert rep_good.status == "verified"
    assert rep_good.unsupported_claims == []

    missing_file = AgentResult(
        stdout="5 passed in 0.10s\n",
        stderr="",
        exit_code=0,
        diff="diff --git a/other.py b/other.py\n+++ b/other.py\n",
        reported_claims=["Updated phantom.py and 5 tests passed"],
    )
    rep_miss = verify_result(missing_file)
    assert rep_miss.status == "low"
    assert any("file_not_in_diff(phantom.py)" in u for u in rep_miss.unsupported_claims)


def test_codex_adapter_raises_not_implemented_when_missing() -> None:
    adp = CodexAdapter()
    with pytest.raises(NotImplementedError):
        adp.version()
    with pytest.raises(NotImplementedError):
        adp.run("hello", Path("."), Budget())


def test_case_brief_and_report_schemas_valid_and_invalid() -> None:
    brief_schema = json.loads((ROOT / "docs" / "schemas" / "case_brief.schema.json").read_text())
    report_schema = json.loads((ROOT / "docs" / "schemas" / "case_report.schema.json").read_text())

    valid_brief = {
        "case_id": "case-001",
        "created_at": "2026-12-03T14:00:00Z",
        "source": "cli",
        "question": "Fix verifier test failure",
        "evidence": [{"path": "rat_core/verifier.py", "excerpt": "def verify_result", "score": 0.95}],
        "attempts_tried": ["pytest -q"],
        "budget": {"max_steps": 5, "max_seconds": 120, "max_tokens": 8000},
        "consent": {"approved_by_user": True, "preview_hash": "abc123"},
    }
    jsonschema.validate(valid_brief, brief_schema)

    invalid_brief = {**valid_brief, "source": "unknown_source"}
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(invalid_brief, brief_schema)

    valid_report = {
        "case_id": "case-001",
        "status": "solved",
        "answer": "Fixed verifier check.",
        "claims": [{"text": "5 tests passed", "evidence_refs": ["logs/t1.txt"]}],
        "cost": {"tokens": 420, "seconds": 3.4, "agents": [{"name": "claude_code", "version": "2.1.331"}]},
        "verifier_verdict": {"status": "verified", "unsupported_claims": []},
    }
    jsonschema.validate(valid_report, report_schema)

    # Invalid: claim with empty evidence_refs
    invalid_report = {**valid_report, "claims": [{"text": "ungrounded claim", "evidence_refs": []}]}
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(invalid_report, report_schema)


def test_vitals_corrections_diacritics_and_linear_paste_speed(tmp_path: Path) -> None:
    import time

    # Diacritic-safe Vietnamese + polite-override checks
    assert is_correction("Cảm ơn nhưng vẫn sai rồi") is True
    assert is_correction("Không đúng đâu") is True
    assert is_correction("khong dung roi") is True
    assert is_correction("Không dùng thư viện ngoài nhé") is False
    assert is_correction("That's wrong, try again") is True
    assert is_correction("Thanks, looks great!") is False

    # 500k unbroken paste must stay strictly linear (< 0.5s)
    t0 = time.perf_counter()
    toks = estimate_tokens("a" * 500_000)
    assert toks == 125_000
    assert (time.perf_counter() - t0) < 0.5

    # Claude Code JSONL log inspection
    log = tmp_path / "session.jsonl"
    lines = [
        {"message": {"role": "user", "content": "Fix bug"}},
        {"message": {"role": "assistant", "usage": {"input_tokens": 1000, "cache_read_input_tokens": 123000}}},
        {"subtype": "compact_boundary"},
        {"message": {"role": "user", "content": "Cảm ơn nhưng vẫn sai"}},
        {"message": {"role": "assistant", "usage": {"input_tokens": 2000, "cache_read_input_tokens": 122000}}},
        {"message": {"role": "user", "content": "Không dùng thư viện đó"}},
    ]
    log.write_text("\n".join(json.dumps(x) for x in lines) + "\n")
    v = inspect_claude_session(log, context_limit=200_000)
    assert v.context_tokens == 124_000
    assert v.context_pct == 62.0
    assert v.remaining_pct == 38.0
    assert v.compactions == 1
    assert v.corrections == 1
    assert v.level == "yellow"
    assert "còn 38%" in v.format_bar()

    # Antigravity transcript auto-detection
    agy_log = tmp_path / "transcript.jsonl"
    agy_lines = [
        {"type": "USER_INPUT", "content": "Start task"},
        {"type": "PLANNER_RESPONSE", "input_tokens": 2000, "cache_read_tokens": 498000, "output_tokens": 300},
        {"type": "USER_INPUT", "content": "Không đúng rồi"},
    ]
    agy_log.write_text("\n".join(json.dumps(x) for x in agy_lines) + "\n")
    av = inspect_session(agy_log)
    assert av.source == "antigravity"
    assert av.context_tokens == 500_000
    assert av.remaining_pct == 21.9
    assert av.corrections == 1
    assert "[Antigravity]" in av.format_bar() and "còn 22%" in av.format_bar()


def test_engine_routing_auto_triage_and_arbiter(tmp_path: Path) -> None:
    from rat_core.adapters import AgyAdapter, ClaudeCodeAdapter, GeminiAdapter, OllamaAdapter, get_adapter
    from rat_core.config import WakeupConfig
    from rat_core.engine import RuntimeStatus, TurnOutcome, WakeupEngine, classify_intent, score_candidate
    from rat_core.verifier import VerificationReport

    assert isinstance(get_adapter("agy"), AgyAdapter)
    assert get_adapter("agy-claude").name == "agy-claude"
    assert get_adapter("agy-gemini").name == "agy-gemini"
    assert isinstance(get_adapter("claude"), ClaudeCodeAdapter)
    assert isinstance(get_adapter("gemini"), GeminiAdapter)
    assert isinstance(get_adapter("ollama"), OllamaAdapter)

    # Auto-triage: light conceptual Q&A -> local, repo/code tasks -> repo
    assert classify_intent("context collapse là gì") == "local"
    assert classify_intent("hi") == "local"
    assert classify_intent("fix bug in rat_core/engine.py") == "repo"
    assert classify_intent("chạy pytest và sửa lỗi") == "repo"

    cfg = WakeupConfig(state_dir=tmp_path, default_order=("claude", "agy-claude", "agy-gemini", "ollama"))
    eng = WakeupEngine(cfg)
    runtimes = (
        RuntimeStatus("claude", True, "/opt/homebrew/bin/claude", False, "quota low (7d 4%)", d7_rem=4.0),
        RuntimeStatus("agy-claude", True, "/usr/local/bin/agy", True, "7d 86%", d7_rem=86.0),
        RuntimeStatus("agy-gemini", True, "/usr/local/bin/agy", False, "quota low (7d 8%)", d7_rem=8.0),
        RuntimeStatus("gemini", True, "/usr/local/bin/gemini", False, "needs GEMINI_API_KEY"),
        RuntimeStatus("ollama", True, "/usr/local/bin/ollama", True, "local · 0 quota"),
    )

    # Repo prompt skips low-quota claude -> agy-claude
    dec_repo = eng.choose_agent(prompt="fix tests/test_rat_core.py", runtimes=runtimes)
    assert dec_repo.agent == "agy-claude" and not dec_repo.triaged_local

    # Light Q&A prompt auto-triages to ollama (0 cloud quota!)
    dec_light = eng.choose_agent(prompt="context collapse là gì", runtimes=runtimes)
    assert dec_light.agent == "ollama" and dec_light.triaged_local

    # Explicit pin overrides auto-triage
    dec_pin = eng.choose_agent(prompt="context collapse là gì", preferred="claude", runtimes=runtimes)
    assert dec_pin.agent == "claude"

    # @file and dragged-path attachment expansion (respects byte cap & skips binaries)
    from rat_core.engine import expand_file_attachments

    sample = tmp_path / "notes.py"
    sample.write_text("x = 42\nprint(x)\n", encoding="utf-8")
    bin_f = tmp_path / "img.bin"
    bin_f.write_bytes(b"\x00\x01\x02binary")
    expanded, attached = expand_file_attachments("review @notes.py and @img.bin", tmp_path)
    assert len(attached) == 1 and attached[0][0] == sample.resolve()
    assert "x = 42" in expanded and "img.bin" not in expanded.split("Attached files:")[1]

    # Arbiter prefers verified + exit 0 over rejected
    o_pass = TurnOutcome("t1", AgentResult("ok", "", 0, "", wall_seconds=4.0, agent_name="agy-claude"), VerificationReport("verified", []), tmp_path, "ok")
    o_fail = TurnOutcome("t2", AgentResult("bad", "", 0, "", wall_seconds=1.0, agent_name="ollama"), VerificationReport("rejected", ["All tests passed"]), tmp_path, "bad")
    assert score_candidate(o_pass) > score_candidate(o_fail)


def test_store_multi_chat_and_adaptive_quota(tmp_path: Path) -> None:
    from rat_core.config import WakeupConfig
    from rat_core.store import SessionTurn, WorkspaceStore

    cfg = WakeupConfig(state_dir=tmp_path / "state", project_roots=(tmp_path / "repos",))
    store = WorkspaceStore(cfg)
    proj_a = tmp_path / "repos" / "proj-alpha"
    proj_b = tmp_path / "repos" / "proj-beta"
    (proj_a / ".git").mkdir(parents=True)
    (proj_b / ".git").mkdir(parents=True)

    st = store.load_state()
    store.record_project_visit(proj_a, st)
    store.record_project_visit(proj_b, st)
    reloaded = store.load_state()
    assert reloaded.last_project == str(proj_b.resolve())
    assert store.discover_projects(reloaded) == [proj_b.resolve(), proj_a.resolve()]

    # Remove project keeps list clean; add_project brings it back
    assert store.remove_project("proj-beta", reloaded) == proj_b.resolve()
    assert store.discover_projects(reloaded) == [proj_a.resolve()]
    assert store.add_project(proj_b, reloaded) == proj_b.resolve()

    cid1 = store.create_chat(proj_a, reloaded, title="Phase 3b analysis")
    store.append_turn(proj_a, SessionTurn.make("agy-claude", "Check DAPO", "Looks good", "verified", tokens=50_000), chat_id=cid1)
    cid2 = store.create_chat(proj_a, reloaded, title="Router cleanup")
    store.rename_chat(proj_a, cid2, "Clean router")
    assert store.get_chat_title(proj_a, cid2) == "Clean router"
    assert len(store.load_turns(proj_a, chat_id=cid1)) == 1
    assert len(store.load_turns(proj_a, chat_id=cid2)) == 0

    # Archive & unarchive chat (non-destructive)
    next_cid = store.archive_chat(proj_a, cid2, reloaded)
    assert next_cid == cid1
    assert cid2 not in {c.chat_id for c in store.list_chats(proj_a)}
    restored = store.unarchive_last_chat(proj_a, reloaded)
    assert restored == cid2
    assert cid2 in {c.chat_id for c in store.list_chats(proj_a)}

    # Adaptive quota tracking & self-calibration
    store.write_agy_limit("agy-claude", 100, 100)
    store.record_agy_usage("agy-claude", 300_000)
    d7, h5 = store.effective_agy_quota("agy-claude")
    assert d7 is not None and d7 < 100.0
    assert h5 is not None and h5 < 100.0
    store.write_agy_limit("agy-claude", 98, 95)
    learned = store.read_agy_limits()["agy-claude"]
    assert learned["tokens_per_pct_7d"] == 150_000
    assert learned["tokens_per_pct_5h"] == 60_000

    # When a lane hits 0% included quota, overflow decrements AI credits
    store.write_agy_limit("agy-gemini", 0, 0)
    store.write_credits(100)
    store.record_agy_usage("agy-gemini", 100_000)
    assert store.read_credits() == 98


def test_chat_health_300k_cap_and_handoff(tmp_path: Path) -> None:
    from rat_core.config import WakeupConfig
    from rat_core.engine import WakeupEngine
    from rat_core.store import SessionTurn

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "demo-repo"
    proj.mkdir()

    # Lean healthy chat: uses last_tokens (70k/300k), NOT sum
    t1 = SessionTurn.make("agy-claude", "Add health badge", "Done.", "verified", tokens=60_000)
    t2 = SessionTurn.make("agy-claude", "Now add tests", "Added 3 tests.", "verified", tokens=70_000)
    h1 = eng.assess_chat_health([t1, t2])
    assert h1.level == "ok" and h1.last_tokens == 70_000 and h1.remaining_tokens == 230_000 and h1.tokens_exact is True

    # Per-lane honest caps: ollama uses 32k cap & marks estimated tokens with `~`
    ol_turn = SessionTurn.make("ollama", "explain recursion", "A function calling itself.", "verified", tokens=None)
    h_ol = eng.assess_chat_health([ol_turn], lane="ollama")
    assert h_ol.token_cap == 32_000 and h_ol.tokens_exact is False and "~" in h_ol.short_badge()
    assert eng.assess_chat_health([], lane="claude").token_cap == 200_000

    # Approaching 300k cap (>=255k) triggers rot
    t3 = SessionTurn.make("agy-claude", "Check edge cases", "Checked.", "verified", tokens=260_000)
    h_cap = eng.assess_chat_health([t1, t2, t3])
    assert h_cap.level == "rot" and "/handoff" in h_cap.short_badge()

    # 2 recent Vietnamese/English corrections trigger rot even at low tokens
    c1 = SessionTurn.make("agy-claude", "Fix parser", "Fixed.", "verified", tokens=20_000)
    c2 = SessionTurn.make("agy-claude", "Không đúng đâu, sửa lại", "Retried.", "verified", tokens=22_000)
    c3 = SessionTurn.make("agy-claude", "Still wrong, try again", "Retried 2.", "verified", tokens=25_000)
    h_spin = eng.assess_chat_health([c1, c2, c3])
    assert h_spin.level == "rot" and h_spin.recent_corrections == 2

    # Clean deterministic handoff creates a fresh chat with compressed state
    st = eng.store.load_state()
    old_cid = eng.store.create_chat(proj, st, title="old thread")
    for t in (t1, t2, t3):
        eng.store.append_turn(proj, t, chat_id=old_cid)
    pkt = eng.run_handoff(proj, old_cid, st, use_ollama=False)
    assert pkt.new_chat_id != old_cid
    assert pkt.tokens_after < pkt.tokens_before
    assert len(eng.store.load_turns(proj, chat_id=pkt.new_chat_id)) == 1


def test_evolve_detects_wasted_cloud_and_corrections(tmp_path: Path) -> None:
    from rat_core.config import WakeupConfig
    from rat_core.evolve import analyze_runs
    from rat_core.store import SessionTurn, WorkspaceStore

    cfg = WakeupConfig(state_dir=tmp_path / "state")
    store = WorkspaceStore(cfg)
    proj = tmp_path / "demo"
    proj.mkdir()
    store.append_turn(proj, SessionTurn.make("agy-claude", "hi", "hello", "verified", tokens=45_000))
    store.append_turn(proj, SessionTurn.make("ollama", "Không đúng đâu", "fixed", "verified", tokens=500))
    append_entry(
        cfg.runlog_file,
        RunLogEntry("t1", "agy-claude", "1.0", {"max_steps": 10}, 45_000, 5.2, "verified", []),
    )

    rep = analyze_runs(cfg)
    assert rep.total_runs == 1
    assert len(rep.wasted_cloud_turns) == 1
    assert len(rep.corrected_examples) == 1
    assert any("auto-triage" in r for r in rep.recommendations)


def test_shell_slash_and_at_file_completer(tmp_path: Path, monkeypatch) -> None:
    from prompt_toolkit.document import Document
    from rat_core.shell import _build_completer

    (tmp_path / "alpha.py").write_text("print(1)\n", encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    comp = _build_completer()

    slash_hits = [c.text for c in comp.get_completions(Document("/ha"), None)]
    assert "/handoff" in slash_hits

    file_hits = [c.text for c in comp.get_completions(Document("check @alp"), None)]
    assert "@alpha.py" in file_hits


def test_slsc_ledger_replay_and_handoff_preservation(tmp_path: Path) -> None:
    from rat_core.config import WakeupConfig
    from rat_core.engine import WakeupEngine
    from rat_core.ledger import (
        StateEvent,
        extract_diff_events,
        parse_ledger_events_json,
        render_state_block,
        replay_ledger,
    )
    from rat_core.store import SessionTurn

    evs = [
        StateEvent(1, "constraint", "no-sidebar", "Keep native Terminal with no sidebar", "user"),
        StateEvent(1, "decision", "backend", "Use GPU T4", "user"),
        StateEvent(2, "decision", "backend", "Switch to TPU v5e-8", "user"),
        StateEvent(2, "task_open", "t1", "Add /undo command", "user"),
        StateEvent(3, "task_done", "t1", "Implemented /undo", "user"),
        StateEvent(3, "task_open", "t2", "Verify Kaggle TPU job", "user"),
    ]
    st = replay_ledger(evs)
    assert st.decisions["backend"] == "Switch to TPU v5e-8"
    assert "no-sidebar" in st.constraints
    assert "t1" in st.completed_tasks and "t1" not in st.open_tasks
    assert "t2" in st.open_tasks
    assert "1 open" in st.badge() and "1 rules" in st.badge()

    diff_evs = extract_diff_events("diff --git a/rat_core/shell.py b/rat_core/shell.py\n+++ b/rat_core/shell.py\n", turn=4)
    assert len(diff_evs) == 1 and diff_evs[0].key == "rat_core/shell.py"

    parsed = parse_ledger_events_json('```json\n{"events": [{"type": "fact", "key": "cap", "value": "300k"}]}\n```', turn=5)
    assert len(parsed) == 1 and parsed[0].type == "fact" and parsed[0].value == "300k"

    # Handoff carries ledger events deterministically into the new chat
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "repo"
    proj.mkdir()
    wstate = eng.store.load_state()
    old_cid = eng.store.create_chat(proj, wstate, title="Old")
    eng.store.append_turn(proj, SessionTurn.make("agy-claude", "Build ledger", "Done.", "verified", tokens=50_000), chat_id=old_cid)
    eng.store.append_ledger_events(proj, evs + diff_evs, chat_id=old_cid)

    ho = eng.run_handoff(proj, old_cid, wstate, use_ollama=False)
    assert ho.ledger_events_carried >= len(evs)
    assert "[SESSION STATE LEDGER" in ho.summary
    new_st = eng.store.get_session_state(proj, chat_id=ho.new_chat_id)
    assert "no-sidebar" in new_st.constraints
    assert "rat_core/shell.py" in new_st.files
    assert render_state_block(new_st, "repo").startswith("[SESSION STATE LEDGER")


def test_slsc_local_confidence_and_escalation() -> None:
    from rat_core.engine import assess_local_confidence

    lbl_ok, _ = assess_local_confidence(
        "What is TCP?",
        "TCP is a connection-oriented transport protocol providing reliable ordered packet delivery.",
        other_responses=[
            "TCP is a reliable connection-oriented transport protocol for ordered packet delivery.",
        ],
    )
    assert lbl_ok == "verified"

    lbl_hedged, _ = assess_local_confidence("Check main.py", "I'm not sure, I cannot access your local files.")
    assert lbl_hedged == "low"

    lbl_disagree, _ = assess_local_confidence(
        "Compare X and Y",
        "Alpha beta gamma delta epsilon zeta eta theta.",
        other_responses=["Quantum cryptography lattice homomorphic polynomial rings."],
    )
    assert lbl_disagree == "low"


def test_agent_routing_rules_and_verifier_readonly_fix(tmp_path: Path) -> None:
    from rat_core.adapters.base import AgentResult
    from rat_core.config import WakeupConfig
    from rat_core.engine import RuntimeStatus, WakeupEngine, classify_intent
    from rat_core.verifier import verify_result

    assert classify_intent("what is git rebase?") == "local"
    assert classify_intent("add /sh hotkey to shell.py") == "repo"
    assert classify_intent("explain how it works in engine.py") == "repo"

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    runtimes = (
        RuntimeStatus("agy-claude", True, "/usr/bin/agy", True, "7d 86%"),
        RuntimeStatus("ollama", True, "/usr/bin/ollama", True, "∞ local"),
    )
    assert eng.choose_agent(prompt="add /sh hotkey to shell.py", runtimes=runtimes).agent == "agy-claude"
    assert eng.choose_agent(prompt="what is TCP?", runtimes=runtimes).agent == "ollama"
    assert eng.choose_agent(prompt="what is TCP?", runtimes=runtimes, allow_local_triage=False).agent == "agy-claude"
    assert eng.choose_agent(prompt="what is TCP?", preferred="agy-claude", runtimes=runtimes).agent == "agy-claude"
    assert eng.choose_agent(local_only=True, runtimes=runtimes).agent == "ollama"
    with pytest.raises(ValueError, match="Unknown agent"):
        eng.choose_agent(preferred="nope", runtimes=runtimes)
    with pytest.raises(RuntimeError, match="not found"):
        eng.choose_agent(preferred="claude", runtimes=(RuntimeStatus("claude", False, "", False, ""),))

    # Read-only reference to shell.py:445 must NOT trigger false-positive file_not_in_diff
    r_explain = AgentResult(
        stdout="typing !<cmd> runs a command (shell.py:445)",
        stderr="",
        exit_code=0,
        diff="",
        reported_claims=["**What exists:** typing `!<cmd>` runs a single command (`shell.py:445`)."],
    )
    rep_explain = verify_result(r_explain)
    assert rep_explain.status == "verified"

    # Actual edit claim without diff MUST still be flagged
    r_edit_lie = AgentResult(
        stdout="Edited shell.py",
        stderr="",
        exit_code=0,
        diff="",
        reported_claims=["Edited shell.py to add /sh."],
    )
    rep_lie = verify_result(r_edit_lie)
    assert rep_lie.status == "low" and any("file_not_in_diff(shell.py)" in u for u in rep_lie.unsupported_claims)


def _escalation_engine(tmp_path: Path, monkeypatch, cloud_result):
    """Engine whose local agent gives a hedged answer; cloud_result is an AgentResult or an Exception."""
    from rat_core.config import WakeupConfig
    from rat_core.engine import RouteDecision, TurnOutcome, WakeupEngine
    from rat_core.store import WakeupState
    from rat_core.verifier import VerificationReport

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    local = AgentResult(stdout="I'm not sure.", stderr="", exit_code=0, diff="", agent_name="ollama")

    def fake_choose(prompt="", preferred=None, allow_local_triage=True, **_):
        if allow_local_triage:
            return RouteDecision("ollama", "triage", (), triaged_local=True)
        if cloud_result == "unavailable":
            raise RuntimeError("no cloud agent")
        return RouteDecision("claude", "cloud", ())

    def fake_execute_once(agent, **_):
        if agent == "ollama":
            res = local
        elif isinstance(cloud_result, Exception):
            raise cloud_result
        else:
            res = cloud_result
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", res.stdout)

    monkeypatch.setattr(eng, "choose_agent", fake_choose)
    monkeypatch.setattr(eng, "execute_once", fake_execute_once)
    monkeypatch.setattr("shutil.which", lambda _: None)
    return eng, WakeupState()


@pytest.mark.parametrize(
    ("cloud", "expected_agent", "escalated"),
    [
        (AgentResult(stdout="cloud answer", stderr="", exit_code=0, diff="", agent_name="claude"), "claude", True),
        (AgentResult(stdout="boom", stderr="", exit_code=1, diff="", agent_name="claude"), "ollama", False),
        (RuntimeError("crashed"), "ollama", False),
        ("unavailable", "ollama", False),
    ],
)
def test_escalation_keeps_local_result_on_failure(tmp_path, monkeypatch, cloud, expected_agent, escalated) -> None:
    eng, state = _escalation_engine(tmp_path, monkeypatch, cloud)
    out = eng.execute_chat_turn("Check main.py", tmp_path, "c1", state)
    assert out.result.agent_name == expected_agent
    assert (out.escalated_from == "ollama") is escalated
    assert out.epistemic_label == ("" if escalated else "low")
    if not escalated:
        assert "escalation" in out.epistemic_note


def _git_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    for cmd in (["init", "-b", "main"], ["config", "user.email", "t@example.com"], ["config", "user.name", "T"]):
        subprocess.run(["git", *cmd], cwd=repo, check=True, capture_output=True)
    (repo / "a.py").write_text("a = 1\nb = 2\nc = 3\n")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)
    return repo


def test_undo_is_task_scoped_and_preserves_prior_edits(tmp_path: Path) -> None:
    from rat_core.worktree import diff_between, snapshot_tree, undo_patch

    repo = _git_repo(tmp_path)
    (repo / "a.py").write_text("a = 100\nb = 2\nc = 3\n")  # pre-existing user edit
    before = snapshot_tree(repo)
    (repo / "a.py").write_text("a = 100\nb = 2\nc = 300\n")  # agent edit
    patch = diff_between(repo, before, snapshot_tree(repo))
    assert "c = 300" in patch and "a = 100" not in patch.replace(" a = 100", "")

    ok, _ = undo_patch(repo, patch, apply=True)
    assert ok
    assert (repo / "a.py").read_text() == "a = 100\nb = 2\nc = 3\n"


def test_undo_refuses_when_file_changed_since(tmp_path: Path) -> None:
    from rat_core.worktree import diff_between, snapshot_tree, undo_patch

    repo = _git_repo(tmp_path)
    before = snapshot_tree(repo)
    (repo / "a.py").write_text("a = 1\nb = 2\nc = 300\n")
    patch = diff_between(repo, before, snapshot_tree(repo))
    (repo / "a.py").write_text("a = 1\nb = 2\nc = 999\n")  # user edited the same line afterwards
    ok, msg = undo_patch(repo, patch, apply=True)
    assert not ok and msg
    assert (repo / "a.py").read_text().endswith("c = 999\n")


def test_verifier_ignores_incidental_words_and_checks_runner_output() -> None:
    def res(stdout: str, claim: str, code: int = 0) -> AgentResult:
        return AgentResult(stdout=stdout, stderr="", exit_code=code, diff="", reported_claims=[claim])

    # "OK"/"ERROR" in prose must not count as test evidence
    assert verify_result(res("Everything looks OK, no ERROR handling needed", "All tests pass")).status == "low"
    # real pytest output supports the claim
    assert verify_result(res("===== 5 passed in 0.1s =====", "All tests pass")).status == "verified"
    # a failure summary contradicts it
    assert verify_result(res("3 passed, 1 failed", "All tests pass")).status == "rejected"
    # non-zero exit is never verified, and the summary says what verified does not mean
    assert verify_result(res("done", "Done", code=1)).status == "rejected"
    ok = verify_result(AgentResult(stdout="hi", stderr="", exit_code=0, diff=""))
    assert ok.status == "verified" and "not independently verified" in ok.summary


def test_undo_handles_created_deleted_and_renamed_files(tmp_path: Path) -> None:
    from rat_core.worktree import diff_between, snapshot_tree, undo_patch

    repo = _git_repo(tmp_path)
    (repo / "to_delete.py").write_text("del_me = 1\n")
    (repo / "to_rename.py").write_text("rename_me = 1\n")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-m", "more files"], cwd=repo, check=True, capture_output=True)

    before = snapshot_tree(repo)
    assert before is not None

    # Agent creates an untracked file, deletes a file, and renames a file
    (repo / "created.py").write_text("new_file = True\n")
    (repo / "to_delete.py").unlink()
    (repo / "to_rename.py").rename(repo / "renamed.py")

    after = snapshot_tree(repo)
    assert after is not None
    patch = diff_between(repo, before, after)
    assert "created.py" in patch

    ok, msg = undo_patch(repo, patch, apply=True)
    assert ok, msg
    assert not (repo / "created.py").exists()
    assert (repo / "to_delete.py").read_text() == "del_me = 1\n"
    assert (repo / "to_rename.py").read_text() == "rename_me = 1\n"
    assert not (repo / "renamed.py").exists()


def test_execute_once_preserves_nonempty_worktree(tmp_path: Path, monkeypatch) -> None:
    from rat_core.config import WakeupConfig
    from rat_core.engine import WakeupEngine
    from rat_core.worktree import TaskWorktree, cleanup_worktree

    repo = _git_repo(tmp_path)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))

    class FakeAdapter:
        name = "fake"

        def run(self, _task, workdir: Path, _budget):
            (workdir / "generated.txt").write_text("kept\n")
            return AgentResult(
                stdout="done",
                stderr="",
                exit_code=0,
                diff="diff --git a/generated.txt b/generated.txt\n+kept\n",
                agent_name="fake",
                agent_version="0.1",
            )

    monkeypatch.setattr("rat_core.engine.get_adapter", lambda *_a, **_kw: FakeAdapter())
    out = eng.execute_once("fake", "make file", repo, use_worktree=True, keep_worktree=False)
    assert out.worktree_path is not None and out.worktree_path.exists()
    assert (out.worktree_path / "generated.txt").read_text() == "kept\n"
    cleanup_worktree(TaskWorktree(repo, out.worktree_path, out.worktree_branch or ""))


def test_toolbar_cache_avoids_repeated_probes(tmp_path: Path, monkeypatch) -> None:
    from rat_core.config import WakeupConfig
    from rat_core.engine import WakeupEngine
    from rat_core.shell import _format_toolbar, _invalidate_toolbar_cache

    _invalidate_toolbar_cache()
    monkeypatch.chdir(tmp_path)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    calls = 0
    orig_load_turns = eng.store.load_turns

    def counted_load_turns(*args, **kwargs):
        nonlocal calls
        calls += 1
        return orig_load_turns(*args, **kwargs)

    monkeypatch.setattr(eng.store, "load_turns", counted_load_turns)
    t1 = _format_toolbar(eng, "ollama", "default")
    t2 = _format_toolbar(eng, "ollama", "default")
    assert t1 == t2 and calls == 1
    _invalidate_toolbar_cache()
    _format_toolbar(eng, "ollama", "default")
    assert calls == 2


def test_enforced_modes_effort_and_action_intent_routing(tmp_path: Path) -> None:
    from rat_core.adapters import AgyAdapter, ClaudeCodeAdapter, get_adapter
    from rat_core.adapters.agy import agy_cli_mode, summarize_tool_call
    from rat_core.engine import classify_intent
    from rat_core.shell import _cycle_mode, _diff_changed_files, _is_inside_project

    ag_plan = get_adapter("agy-claude", effort="high", mode="plan")
    assert isinstance(ag_plan, AgyAdapter)
    assert ag_plan.effort == "high" and agy_cli_mode(ag_plan.mode) == "plan"

    ag_arch = get_adapter("agy-gemini", effort="xhigh", mode="architect")
    assert isinstance(ag_arch, AgyAdapter)
    assert ag_arch.effort == "xhigh" and agy_cli_mode(ag_arch.mode) == "plan"

    ag_build = get_adapter("agy-claude", mode="build")
    assert isinstance(ag_build, AgyAdapter) and agy_cli_mode(ag_build.mode) == "auto"

    cl_plan = get_adapter("claude", effort="max", mode="ask")
    assert isinstance(cl_plan, ClaudeCodeAdapter)
    assert cl_plan.effort == "max" and cl_plan.mode == "ask"

    # Short coding follow-ups must NOT hijack to tool-less local Ollama
    assert classify_intent("fix it") == "repo"
    assert classify_intent("run tests") == "repo"
    assert classify_intent("do that") == "repo"
    assert classify_intent("explain this repo") == "repo"
    assert classify_intent("hi") == "local"
    assert classify_intent("thanks!") == "local"

    # Structured tool summary extraction
    (tmp_path / "src").mkdir()
    f_path = tmp_path / "src" / "app.py"
    f_path.write_text("x = 1\n")
    v1, d1 = summarize_tool_call(
        "read_file",
        {"tool_info": {"parameters": {"Path": str(f_path), "StartLine": 10, "EndLine": 30}}},
        tmp_path,
    )
    assert v1 == "read" and d1 == "src/app.py:10-30"
    v2, d2 = summarize_tool_call("edit_file", {"tool_info": {"parameters": {"Path": str(f_path)}}}, tmp_path)
    assert v2 == "edit" and d2 == "src/app.py"
    v3, d3 = summarize_tool_call("run_command", {"tool_info": {"parameters": {"CommandLine": "pytest -q tests/"}}}, tmp_path)
    assert v3 == "run" and d3 == "pytest -q tests/"

    # Mode cycling, project detection, and diff file list
    assert _cycle_mode("build") == "plan"
    assert _cycle_mode("plan") == "architect"
    assert _cycle_mode("architect") == "ask"
    assert _cycle_mode("ask") == "build"

    repo_sub = tmp_path / "myrepo" / "pkg"
    (tmp_path / "myrepo" / ".git").mkdir(parents=True)
    repo_sub.mkdir(parents=True)
    assert _is_inside_project(repo_sub, []) is True
    assert _is_inside_project(Path.home(), []) is False

    sample_diff = "diff --git a/rat_core/shell.py b/rat_core/shell.py\n+++ b/rat_core/shell.py\n+x\n"
    assert _diff_changed_files(sample_diff) == ["rat_core/shell.py"]


def test_cancel_watcher_kills_subprocess_and_records_undoable_diff(tmp_path: Path) -> None:
    import sys
    import threading
    import time
    from rat_core.adapters.base import start_cancel_watcher
    from rat_core.config import WakeupConfig
    from rat_core.engine import WakeupEngine
    from rat_core.worktree import undo_patch

    # 1. Real OS subprocess group killed promptly on cancel_event.set()
    cancel_ev = threading.Event()
    proc = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(30)"],
        start_new_session=True,
    )
    stop_w = start_cancel_watcher(proc, cancel_ev)
    try:
        t0 = time.monotonic()
        cancel_ev.set()
        proc.wait(timeout=2.0)
        assert (time.monotonic() - t0) < 1.0
    finally:
        stop_w.set()

    # 2. Aborted chat turn with partial file edits records a cancelled turn so /undo works
    repo = _git_repo(tmp_path)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    state = eng.store.load_state()
    cid = eng.store.create_chat(repo, state)
    turn_cancel = threading.Event()

    class PartialAbortAdapter:
        name = "agy-claude"

        def run(self, _task, workdir: Path, _budget, cancel_event=None, **_kw):
            (workdir / "a.py").write_text("a = 1\nb = 999\nc = 3\n")
            if cancel_event is not None:
                cancel_event.set()
            return AgentResult(stdout="", stderr="", exit_code=130, diff="", agent_name="agy-claude", agent_version="1.0")

    orig_get = __import__("rat_core.engine", fromlist=["get_adapter"]).get_adapter
    import rat_core.engine as eng_mod

    eng_mod.get_adapter = lambda *_a, **_kw: PartialAbortAdapter()  # type: ignore[assignment]
    try:
        out = eng.execute_chat_turn(
            "refactor a.py",
            repo,
            cid,
            state,
            pinned_agent="agy-claude",
            cancel_event=turn_cancel,
        )
    finally:
        eng_mod.get_adapter = orig_get  # type: ignore[assignment]

    assert turn_cancel.is_set()
    assert "b = 999" in out.result.diff
    turns = eng.store.load_turns(repo, chat_id=cid)
    assert len(turns) == 1 and turns[0].verdict == "cancelled"
    ok, _ = undo_patch(repo, turns[-1].diff, apply=True)
    assert ok and (repo / "a.py").read_text() == "a = 1\nb = 2\nc = 3\n"


def test_agy_stream_separates_tools_from_markdown_and_preserves_indentation(tmp_path: Path) -> None:
    import sys
    from rat_core.adapters.agy import AgyAdapter

    fake_agy = tmp_path / "fake_agy.py"
    fake_agy.write_text(
        "#!/usr/bin/env python3\n"
        "import json, sys\n"
        "if '--version' in sys.argv:\n"
        "    print('1.2.0'); sys.exit(0)\n"
        "events = [\n"
        "    {'event': 'init', 'conversation_id': 'conv-123'},\n"
        "    {'event': 'step_update', 'step_update': {'step_type': 'tool', 'state': 'ACTIVE', 'tool_name': 'read_file', 'tool_info': {'parameters': {'Path': 'hello.py'}}}},\n"
        "    {'event': 'step_update', 'step_update': {'step_type': 'agent_response', 'text_delta': '```python\\ndef f():\\n    return 42\\n```'}},\n"
        "    {'event': 'result', 'result': {'conversation_id': 'conv-123', 'usage': {'total_tokens': 1234}, 'response': '```python\\ndef f():\\n    return 42\\n```'}},\n"
        "]\n"
        "for e in events:\n"
        "    print(json.dumps(e), flush=True)\n",
        encoding="utf-8",
    )
    fake_agy.chmod(0o755)

    deltas: list[str] = []
    tools: list[tuple[str, str]] = []
    adp = AgyAdapter(binary=str(fake_agy), mode="plan", effort="high")
    res = adp.run(
        "inspect hello.py",
        tmp_path,
        Budget(),
        on_delta=deltas.append,
        on_tool=lambda _i, verb, det, *_rest: tools.append((verb, det)),
    )
    streamed = "".join(deltas)
    assert "\033" not in streamed
    assert "    return 42" in streamed
    assert "    return 42" in res.response_text
    assert tools == [("read", "hello.py")]
    assert res.tokens == 1234 and res.conversation_id == "conv-123"
