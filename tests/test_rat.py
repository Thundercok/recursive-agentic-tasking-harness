"""Unit tests for rat (worktree, runlog, verifier, schemas) — zero network calls."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import jsonschema
import pytest

from rat.adapters.base import AgentResult, Budget
from rat.adapters.codex import CodexAdapter
from rat.runlog import RunLogEntry, append_entry, read_entries
from rat.verifier import verify_result
from rat.vitals import estimate_tokens, inspect_claude_session, inspect_session, is_correction
from rat.worktree import capture_diff, cleanup_worktree, create_worktree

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
    append_entry(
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
        diff="diff --git a/rat/verifier.py b/rat/verifier.py\n+++ b/rat/verifier.py\n",
        reported_claims=["All tests pass with 5 passed after updating rat/verifier.py"],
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


def test_codex_adapter_reports_missing_binary() -> None:
    adp = CodexAdapter(binary="rat-nonexistent-codex-cli")
    with pytest.raises(FileNotFoundError):
        adp.version()
    with pytest.raises(FileNotFoundError):
        adp.run("hello", Path("."), Budget())


def test_case_brief_and_report_schemas_valid_and_invalid() -> None:
    brief_schema = json.loads((ROOT / "docs" / "schemas" / "case_brief.schema.json").read_text())
    report_schema = json.loads((ROOT / "docs" / "schemas" / "case_report.schema.json").read_text())

    valid_brief = {
        "case_id": "case-001",
        "created_at": "2026-12-03T14:00:00Z",
        "source": "cli",
        "question": "Fix verifier test failure",
        "evidence": [{"path": "rat/verifier.py", "excerpt": "def verify_result", "score": 0.95}],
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
    from rat.adapters import AgyAdapter, ClaudeCodeAdapter, GeminiAdapter, OllamaAdapter, get_adapter
    from rat.config import WakeupConfig
    from rat.outcomes import RuntimeStatus, TurnOutcome, score_candidate
    from rat.engine import WakeupEngine
    from rat.intent import classify_intent
    from rat.verifier import VerificationReport

    assert isinstance(get_adapter("agy"), AgyAdapter)
    assert get_adapter("agy-claude").name == "agy-claude"
    assert get_adapter("agy-gemini").name == "agy-gemini"
    assert isinstance(get_adapter("claude"), ClaudeCodeAdapter)
    assert isinstance(get_adapter("gemini"), GeminiAdapter)
    assert isinstance(get_adapter("ollama"), OllamaAdapter)

    # Auto-triage: light conceptual Q&A -> local, repo/code tasks -> repo
    assert classify_intent("context collapse là gì") == "local"
    assert classify_intent("hi") == "local"
    assert classify_intent("fix bug in rat/engine.py") == "repo"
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
    dec_repo = eng.choose_agent(prompt="fix tests/test_rat.py", runtimes=runtimes)
    assert dec_repo.agent == "agy-claude" and not dec_repo.triaged_local

    # Light Q&A prompt auto-triages to ollama (0 cloud quota!)
    dec_light = eng.choose_agent(prompt="context collapse là gì", runtimes=runtimes)
    assert dec_light.agent == "ollama" and dec_light.triaged_local

    # Explicit pin overrides auto-triage
    dec_pin = eng.choose_agent(prompt="context collapse là gì", preferred="claude", runtimes=runtimes)
    assert dec_pin.agent == "claude"

    # @file and dragged-path attachment expansion (respects byte cap & skips binaries)
    from rat.intent import expand_file_attachments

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
    from rat.config import WakeupConfig
    from rat.store import SessionTurn, WorkspaceStore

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
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.store import SessionTurn

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "demo-repo"
    proj.mkdir()

    # Lean healthy chat: uses last_tokens (70k/180k), NOT sum
    t1 = SessionTurn.make("agy-claude", "Add health badge", "Done.", "verified", context_tokens=60_000)
    t2 = SessionTurn.make("agy-claude", "Now add tests", "Added 3 tests.", "verified", context_tokens=70_000)
    h1 = eng.assess_chat_health([t1, t2])
    assert h1.level == "ok" and h1.last_tokens == 70_000 and h1.remaining_tokens == 110_000 and h1.tokens_exact is True

    # Per-lane honest caps: ollama uses 32k cap; its size is unreported, so no numbers are shown
    ol_turn = SessionTurn.make("ollama", "explain recursion", "A function calling itself.", "verified", tokens=None)
    h_ol = eng.assess_chat_health([ol_turn], lane="ollama")
    assert h_ol.token_cap == 32_000 and h_ol.tokens_exact is False and h_ol.short_badge() == "● ok"
    assert eng.assess_chat_health([], lane="claude").token_cap == 180_000

    # Approaching 300k cap (>=255k) triggers rot
    t3 = SessionTurn.make("agy-claude", "Check edge cases", "Checked.", "verified", context_tokens=260_000)
    h_cap = eng.assess_chat_health([t1, t2, t3])
    assert h_cap.level == "rot" and "/handoff" in h_cap.short_badge()

    # 2 recent Vietnamese/English corrections trigger rot even at low tokens
    c1 = SessionTurn.make("agy-claude", "Fix parser", "Fixed.", "verified", context_tokens=20_000)
    c2 = SessionTurn.make("agy-claude", "Không đúng đâu, sửa lại", "Retried.", "verified", context_tokens=22_000)
    c3 = SessionTurn.make("agy-claude", "Still wrong, try again", "Retried 2.", "verified", context_tokens=25_000)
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
    from rat.config import WakeupConfig
    from rat.evolve import analyze_runs
    from rat.store import SessionTurn, WorkspaceStore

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
    from rat.shell import _build_completer

    (tmp_path / "alpha.py").write_text("print(1)\n", encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    comp = _build_completer()

    slash_hits = [c.text for c in comp.get_completions(Document("/ha"), None)]
    assert "/handoff" in slash_hits

    file_hits = [c.text for c in comp.get_completions(Document("check @alp"), None)]
    assert "@alpha.py" in file_hits


def test_slsc_ledger_replay_and_handoff_preservation(tmp_path: Path) -> None:
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.ledger import (
        StateEvent,
        extract_diff_events,
        parse_ledger_events_json,
        render_state_block,
        replay_ledger,
    )
    from rat.store import SessionTurn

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

    diff_evs = extract_diff_events("diff --git a/rat/shell.py b/rat/shell.py\n+++ b/rat/shell.py\n", turn=4)
    assert len(diff_evs) == 1 and diff_evs[0].key == "rat/shell.py"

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
    assert "rat/shell.py" in new_st.files
    assert render_state_block(new_st, "repo").startswith("[SESSION STATE LEDGER")


def test_slsc_local_confidence_and_escalation() -> None:
    from rat.intent import assess_local_confidence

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
    from rat.adapters.base import AgentResult
    from rat.config import WakeupConfig
    from rat.outcomes import RuntimeStatus
    from rat.engine import WakeupEngine
    from rat.intent import classify_intent
    from rat.verifier import verify_result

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
    from rat.config import WakeupConfig
    from rat.outcomes import RouteDecision, TurnOutcome
    from rat.engine import WakeupEngine
    from rat.store import WakeupState
    from rat.verifier import VerificationReport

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
    from rat.worktree import diff_between, snapshot_tree, undo_patch

    repo = _git_repo(tmp_path)
    (repo / "a.py").write_text("a = 100\nb = 2\nc = 3\n")  # pre-existing user edit
    before = snapshot_tree(repo)
    (repo / "a.py").write_text("a = 100\nb = 2\nc = 300\n")  # agent edit
    patch = diff_between(repo, before, snapshot_tree(repo))
    assert "c = 300" in patch and "a = 100" not in patch.replace(" a = 100", "")

    ok, _ = undo_patch(repo, patch, apply=True)
    assert ok
    assert (repo / "a.py").read_text() == "a = 100\nb = 2\nc = 3\n"


def test_diff_omits_binary_payload_and_undo_still_reverts_text(tmp_path: Path) -> None:
    from rat.worktree import diff_between, snapshot_tree, undo_patch

    repo = _git_repo(tmp_path)
    before = snapshot_tree(repo)
    (repo / "blob.bin").write_bytes(bytes(range(256)) * 40)
    (repo / "a.py").write_text("a = 1\nb = 2\nc = 300\n")
    patch = diff_between(repo, before, snapshot_tree(repo))
    assert "Binary files" in patch and "GIT binary patch" not in patch and len(patch) < 600
    ok, _ = undo_patch(repo, patch, apply=True)
    assert ok
    assert (repo / "a.py").read_text() == "a = 1\nb = 2\nc = 3\n"


def test_undo_refuses_when_file_changed_since(tmp_path: Path) -> None:
    from rat.worktree import diff_between, snapshot_tree, undo_patch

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
    from rat.worktree import diff_between, snapshot_tree, undo_patch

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
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.worktree import TaskWorktree, cleanup_worktree

    repo = _git_repo(tmp_path)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))

    class FakeAdapter:
        name = "fake"

        def run(self, _task, workdir: Path, _budget, **_hooks):
            (workdir / "generated.txt").write_text("kept\n")
            return AgentResult(
                stdout="done",
                stderr="",
                exit_code=0,
                diff="diff --git a/generated.txt b/generated.txt\n+kept\n",
                agent_name="fake",
                agent_version="0.1",
            )

    monkeypatch.setattr("rat.engine.get_adapter", lambda *_a, **_kw: FakeAdapter())
    out = eng.execute_once("fake", "make file", repo, use_worktree=True, keep_worktree=False)
    assert out.worktree_path is not None and out.worktree_path.exists()
    assert (out.worktree_path / "generated.txt").read_text() == "kept\n"
    cleanup_worktree(TaskWorktree(repo, out.worktree_path, out.worktree_branch or ""))


def test_toolbar_cache_avoids_repeated_probes(tmp_path: Path, monkeypatch) -> None:
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.shell import _format_toolbar, _invalidate_toolbar_cache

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


def test_toolbar_budget_alert_is_cached_with_the_dock(tmp_path: Path, monkeypatch) -> None:
    from rat.budget_guard import ChatBudget, save_chat_budget
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.shell import _format_toolbar, _invalidate_toolbar_cache
    from rat.store import SessionTurn

    _invalidate_toolbar_cache()
    monkeypatch.chdir(tmp_path)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.store.append_turn(tmp_path, SessionTurn.make("ollama", "p", "r", "ok", tokens=900), chat_id="default")
    save_chat_budget(eng.store, tmp_path, "default", ChatBudget(cap_tokens=1000))
    calls = 0
    orig_load_turns = eng.store.load_turns

    def counted_load_turns(*args, **kwargs):
        nonlocal calls
        calls += 1
        return orig_load_turns(*args, **kwargs)

    monkeypatch.setattr(eng.store, "load_turns", counted_load_turns)
    t1 = _format_toolbar(eng, "ollama", "default")
    t2 = _format_toolbar(eng, "ollama", "default")
    assert "budget 90%" in t1
    assert t1 == t2 and calls == 1  # health once per cache fill; spent tokens are read from the file


def test_enforced_modes_effort_and_action_intent_routing(tmp_path: Path) -> None:
    from rat.adapters import AgyAdapter, ClaudeCodeAdapter, get_adapter
    from rat.adapters.agy import agy_cli_mode, summarize_tool_call
    from rat.intent import classify_intent
    from rat.shell import _cycle_mode, _diff_changed_files, _is_inside_project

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
    assert _cycle_mode("ask") == "auto"
    assert _cycle_mode("auto") == "build"

    repo_sub = tmp_path / "myrepo" / "pkg"
    (tmp_path / "myrepo" / ".git").mkdir(parents=True)
    repo_sub.mkdir(parents=True)
    assert _is_inside_project(repo_sub, []) is True
    assert _is_inside_project(Path.home(), []) is False

    sample_diff = "diff --git a/rat/shell.py b/rat/shell.py\n+++ b/rat/shell.py\n+x\n"
    assert _diff_changed_files(sample_diff) == ["rat/shell.py"]


def test_cancel_watcher_kills_subprocess_and_records_undoable_diff(tmp_path: Path, agent_bins) -> None:
    import sys
    import threading
    import time
    from rat.adapters.base import start_cancel_watcher
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.worktree import undo_patch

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

    orig_get = __import__("rat.engine", fromlist=["get_adapter"]).get_adapter
    import rat.engine as eng_mod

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
    from rat.adapters.agy import AgyAdapter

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


def test_paragraph_buffer_option_a_splits_prose_and_preserves_fences() -> None:
    from rat.runtime import ParagraphBuffer

    buf = ParagraphBuffer()
    assert buf.feed("First para") == []
    assert buf.preview_line() == "First para"
    assert buf.feed("graph.\n\n```python\ndef f():\n") == ["First paragraph."]
    # Blank line inside fenced code block must NOT split the fence
    assert buf.feed("\n    return 1\n```\n\nTail") == ["```python\ndef f():\n\n    return 1\n```"]
    assert buf.flush() == "Tail"
    assert buf.flush() is None


def test_session_manager_isolation_drafts_queues_and_unread(tmp_path: Path) -> None:
    from rat.config import WakeupConfig
    from rat.session import SessionConfig, SessionManager
    from rat.store import WorkspaceStore

    cfg = WakeupConfig(state_dir=tmp_path / "state")
    store = WorkspaceStore(cfg)
    sm = SessionManager(store)

    p1 = tmp_path / "repo_a"
    p2 = tmp_path / "repo_b"
    p1.mkdir()
    p2.mkdir()

    # Same chat_id "default" in two different repos must stay isolated
    sm.set_config(p1, "default", SessionConfig(agent="claude", model="opus", mode="plan", effort="high"))
    sm.set_config(p2, "default", SessionConfig(agent="agy-gemini", model="gemini-4-carbon-medium", mode="build", effort="low"))
    assert sm.get_config(p1, "default").agent == "claude"
    assert sm.get_config(p2, "default").agent == "agy-gemini"

    # Independent drafts
    sm.set_draft(p1, "default", "draft for A")
    sm.set_draft(p2, "default", "draft for B")
    assert sm.get_draft(p1, "default") == "draft for A"
    assert sm.get_draft(p2, "default") == "draft for B"

    # Queue snapshots config at enqueue time & persists across reload
    q1 = sm.enqueue(p1, "default", "first queued", config=SessionConfig(agent="claude", mode="plan"))
    sm.set_config(p1, "default", SessionConfig(agent="ollama", mode="build"))
    assert q1.agent == "claude" and q1.mode == "plan"

    sm2 = SessionManager(WorkspaceStore(cfg))
    assert len(sm2.list_queue(p1, "default")) == 1
    assert sm2.list_queue(p1, "default")[0].prompt == "first queued"

    # Unread persistence
    sm2.mark_unread(p1, "default", True)
    assert sm2.is_unread(p1, "default") is True
    assert sm2.unread_count() == 1
    sm2.mark_unread(p1, "default", False)
    assert sm2.unread_count() == 0


def test_execution_manager_concurrent_queue_cancel_and_view_replay(tmp_path: Path, monkeypatch) -> None:
    import threading
    import time
    from rat.config import WakeupConfig
    from rat.outcomes import TurnOutcome
    from rat.engine import WakeupEngine
    from rat.runtime import ExecutionManager
    from rat.session import SessionConfig, SessionManager, session_key
    from rat.ui import ShellEventView
    from rat.verifier import VerificationReport

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store)
    rt = ExecutionManager(eng, sm)
    view = ShellEventView(eng, sm, rt)

    p1 = tmp_path / "proj1"
    p2 = tmp_path / "proj2"
    p1.mkdir()
    p2.mkdir()

    executed: list[tuple[str, str]] = []
    p1_started = threading.Event()
    p1_release = threading.Event()

    def fake_choose(prompt="", preferred=None, **_kw):
        from rat.outcomes import RouteDecision
        return RouteDecision(preferred or "agy-claude", "test", ())

    def fake_execute(prompt, workdir, chat_id, state, pinned_agent=None, on_delta=None, cancel_event=None, **_kw):
        executed.append((workdir.name, prompt))
        if workdir == p1 and prompt == "turn1":
            p1_started.set()
            for _ in range(40):
                if cancel_event and cancel_event.is_set():
                    break
                if p1_release.is_set():
                    break
                time.sleep(0.02)
        if on_delta:
            on_delta(f"Reply to {prompt}\n\n")
        res = AgentResult(stdout=f"Reply to {prompt}", stderr="", exit_code=0, diff="", agent_name=pinned_agent or "agy-claude", wall_seconds=0.1, tokens=100)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", res.stdout)

    monkeypatch.setattr(eng, "choose_agent", fake_choose)
    monkeypatch.setattr(eng, "execute_chat_turn", fake_execute)

    # 1. Start p1 turn1, queue p1 turn2, and concurrently run p2 bg_turn
    st1, _, _ = rt.submit(p1, "c1", "turn1", config=SessionConfig(agent="claude"))
    assert st1 == "started"
    assert p1_started.wait(timeout=1.0)

    st_q, qmsg, _ = rt.submit(p1, "c1", "turn2", config=SessionConfig(agent="claude"))
    assert st_q == "queued" and qmsg is not None

    st2, _, _ = rt.submit(p2, "c2", "bg_turn", config=SessionConfig(agent="agy-gemini"))
    assert st2 == "started"

    # Wait for p2 to finish while viewing p1 -> p2 becomes unread
    # The worker leaves _runs before it queues TurnFinishedEvent, so keep draining until the event lands.
    out_p1: list[str] = []
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        view.drain_events(session_key(p1, "c1"), out_p1.append)
        if not rt.is_running(session_key(p2, "c2")) and any("proj2" in ln and "ready" in ln for ln in out_p1):
            break
        time.sleep(0.02)
    assert any("proj2" in ln and "ready" in ln for ln in out_p1), f"events={out_p1!r}; last_errors={rt._last_errors!r}"
    assert sm.is_unread(p2, "c2") is True

    # Switching to p2 replays the unread reply and clears unread
    out_p2: list[str] = []
    view.enter_session(p2, "c2", out_p2.append)
    assert any("Reply to bg_turn" in ln for ln in out_p2)
    assert sm.is_unread(p2, "c2") is False

    # 2. Release p1 turn1 -> turn2 auto-drains from queue
    p1_release.set()
    deadline = time.monotonic() + 2.0
    while len(executed) < 3 and time.monotonic() < deadline:
        time.sleep(0.02)

    assert ("proj1", "turn1") in executed
    assert ("proj1", "turn2") in executed
    assert ("proj2", "bg_turn") in executed


def test_models_catalog_and_smart_effort_resolution() -> None:
    from rat.adapters import AgyAdapter, get_adapter
    from rat.models import parse_agy_models_output, resolve_agy_model_and_effort

    raw = (
        "\r\x1b[36m⠋\x1b[0m Fetching available models...\r"
        "claude-opus-5-5-high            Claude Opus 5.5 (High)\n"
        "gemini-pro-orchestrator-neon    Orchestrator (Neon)\n"
        "gemini-4-neon-xhigh             Gemini 4 Neon (XHigh)\n"
    )
    parsed = parse_agy_models_output(raw)
    assert ("claude-opus-5-5-high", "Claude Opus 5.5 (High)") in parsed
    assert ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)") in parsed

    assert resolve_agy_model_and_effort("claude-sonnet-5-5-medium", "high") == ("claude-sonnet-5-5-high", None)
    assert resolve_agy_model_and_effort("claude-opus-5-5-medium", "xhigh") == ("claude-opus-5-5-high", None)
    assert resolve_agy_model_and_effort("gemini-4-neon-medium", "xhigh") == ("gemini-4-neon-xhigh", None)
    assert resolve_agy_model_and_effort("gemini-pro-orchestrator-neon", "high") == ("gemini-pro-orchestrator-neon", None)
    assert resolve_agy_model_and_effort(None, "high") == (None, "high")

    orch = get_adapter("agy-orch")
    assert isinstance(orch, AgyAdapter)
    assert orch.model == "gemini-pro-orchestrator-neon"


def test_claude_code_stream_json_tools_and_session_resume(tmp_path: Path) -> None:
    from rat.adapters.claude_code import ClaudeCodeAdapter

    fake_claude = tmp_path / "fake_claude.py"
    args_log = tmp_path / "args.json"
    fake_claude.write_text(
        "#!/usr/bin/env python3\n"
        "import json, sys\n"
        "from pathlib import Path\n"
        "if '--version' in sys.argv:\n"
        "    print('2.1.331'); sys.exit(0)\n"
        f"Path({str(args_log)!r}).write_text(json.dumps(sys.argv[1:]))\n"
        "events = [\n"
        "    {'type': 'system', 'session_id': 'sess-uuid-1'},\n"
        "    {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'name': 'Read', 'input': {'file_path': 'app.py'}}]}},\n"
        "    {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'name': 'Bash', 'input': {'command': 'pytest -q'}}]}},\n"
        "    {'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': 'Hello '}}},\n"
        "    {'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': 'world'}}},\n"
        "    {'type': 'result', 'session_id': 'sess-uuid-1', 'usage': {'input_tokens': 100, 'output_tokens': 50}, 'result': 'Hello world'},\n"
        "]\n"
        "for e in events:\n"
        "    print(json.dumps(e), flush=True)\n",
        encoding="utf-8",
    )
    fake_claude.chmod(0o755)

    deltas: list[str] = []
    tools: list[tuple[str, str]] = []
    adp = ClaudeCodeAdapter(binary=str(fake_claude), mode="build", persist_session=True)
    res = adp.run("check app.py", tmp_path, Budget(), on_delta=deltas.append, on_tool=lambda _i, v, d, *_r: tools.append((v, d)))
    assert "".join(deltas) == "Hello world"
    assert tools == [("read", "app.py"), ("run", "pytest -q")]
    assert res.conversation_id == "sess-uuid-1"
    assert res.tokens == 150
    argv1 = json.loads(args_log.read_text())
    assert "--permission-mode" in argv1 and "auto" in argv1
    assert "--session-id" in argv1

    adp2 = ClaudeCodeAdapter(binary=str(fake_claude), mode="plan", conversation_id="sess-uuid-1")
    adp2.run("plan next", tmp_path, Budget(), on_delta=lambda _c: None)
    argv2 = json.loads(args_log.read_text())
    assert "--resume" in argv2 and "sess-uuid-1" in argv2
    assert "plan" in argv2


def test_claude_code_text_after_a_tool_call_is_a_new_paragraph(tmp_path: Path) -> None:
    from rat.adapters.claude_code import ClaudeCodeAdapter

    def text(*parts: str) -> list[dict]:
        start = {"type": "content_block_start", "content_block": {"type": "text", "text": ""}}
        pieces = [{"type": "content_block_delta", "delta": {"type": "text_delta", "text": p}} for p in parts]
        return [{"type": "stream_event", "event": e} for e in (start, *pieces)]

    events = [*text("Tests ", "pass."), *text("Now the docs."), {"type": "result", "session_id": "s", "result": "Now the docs."}]
    fake = tmp_path / "claude"
    fake.write_text("#!/usr/bin/env python3\nimport sys\nprint('2.1.331' if '--version' in sys.argv else "
                    + repr("\n".join(json.dumps(e) for e in events)) + ")\n", encoding="utf-8")
    fake.chmod(0o755)
    seen: list[str] = []
    ClaudeCodeAdapter(binary=str(fake)).run("go", tmp_path, Budget(), on_delta=seen.append)
    assert "".join(seen) == "Tests pass.\n\nNow the docs."


def test_engine_prompt_cleanliness_and_retry_command(tmp_path: Path, monkeypatch) -> None:
    from rich.console import Console
    from rat.commands import CommandContext, dispatch_command
    from rat.config import WakeupConfig
    from rat.outcomes import RouteDecision, TurnOutcome
    from rat.engine import WakeupEngine
    from rat.runtime import ExecutionManager
    from rat.session import SessionManager
    from rat.store import SessionTurn
    from rat.ui import ShellEventView
    from rat.verifier import VerificationReport

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    seen_prompts: list[str] = []

    monkeypatch.setattr(eng, "choose_agent", lambda **_kw: RouteDecision("agy-claude", "test", ()))

    def fake_once(agent, prompt, **_kw):
        seen_prompts.append(prompt)
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "ok")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    eng.execute_chat_turn("clean prompt", tmp_path, "c1", st, pinned_agent="agy-claude", mode="build")
    assert "[STYLE: BITE-SIZED" not in seen_prompts[-1]

    eng.execute_chat_turn("plan prompt", tmp_path, "c1", st, pinned_agent="agy-claude", mode="plan")
    assert "[MODE: PLAN" in seen_prompts[-1]

    # /retry and /status
    sm = SessionManager(eng.store, st)
    rt = ExecutionManager(eng, sm)
    view = ShellEventView(eng, sm, rt)
    eng.store.append_turn(tmp_path, SessionTurn.make("agy-claude", "last question", "ans", "verified"), chat_id="c2")
    ctx = CommandContext(eng, sm, rt, view, Console(), tmp_path, "c2")
    r_retry = dispatch_command("/retry", ctx)
    assert r_retry.handled and r_retry.inline_prompt == "last question"
    r_status = dispatch_command("/status", ctx)
    assert r_status.handled


def test_surgical_slicing_ast_symbol_and_line_ranges(tmp_path: Path) -> None:
    from rat.token_diet import expand_surgical_attachments

    big = tmp_path / "big.py"
    lines = ["import os\n", "class MyClass:\n", "    def target_method(self):\n", "        return 42\n"]
    lines.extend([f"def helper_{i}():\n    return {i}\n" for i in range(110)])
    big.write_text("".join(lines), encoding="utf-8")

    # Line range slice
    r_slice = expand_surgical_attachments("check @big.py:2-4", tmp_path)
    assert "L2: class MyClass:" in r_slice.expanded_prompt
    assert "helper_50" not in r_slice.expanded_prompt
    assert r_slice.tokens_saved > 0

    # Symbol slice
    r_sym = expand_surgical_attachments("fix @big.py#MyClass", tmp_path)
    assert "class MyClass:" in r_sym.expanded_prompt
    assert "helper_50" not in r_sym.expanded_prompt

    # Auto AST outline on >180-line Python file
    r_auto = expand_surgical_attachments("inspect target_method in @big.py", tmp_path)
    assert "[AST Outline:" in r_auto.expanded_prompt
    assert r_auto.tokens_saved > 0


def test_local_action_detect_and_repo_scout(tmp_path: Path) -> None:
    from rat.token_diet import detect_local_action, scout_candidate_targets

    assert detect_local_action("git status")[0] == "!git status -s"  # type: ignore[index]
    assert detect_local_action("commit push") is None
    assert detect_local_action("run pytest")[0].startswith("!")  # type: ignore[index]
    assert detect_local_action("explain how routing works") is None

    (tmp_path / "router.py").write_text("def choose_best_agent():\n    return 'claude'\n", encoding="utf-8")
    hits = scout_candidate_targets("fix choose_best_agent", tmp_path)
    assert hits and hits[0].rel_path == "router.py" and hits[0].symbol == "choose_best_agent"


def test_warm_agy_session_multi_turn_delta_and_cache_tokens(tmp_path: Path, monkeypatch) -> None:
    from rat.warm_pool import WarmProcessPool

    fake_warm = tmp_path / "fake_warm_agy.py"
    fake_warm.write_text(
        "#!/usr/bin/env python3\n"
        "import json, os, sys\n"
        "print(json.dumps({'event': 'init', 'conversation_id': 'warm-conv-1'}), flush=True)\n"
        "turn = 0\n"
        "for line in sys.stdin:\n"
        "    if not line.strip(): continue\n"
        "    turn += 1\n"
        "    if turn == 1:\n"
        "        usage = {'total_tokens': 30000, 'cache_read_tokens': 0}\n"
        "    else:\n"
        "        usage = {'total_tokens': 60300, 'cache_read_tokens': 29900}\n"
        "    print(json.dumps({'event': 'result', 'result': {'conversation_id': 'warm-conv-1', 'status': 'SUCCESS', 'response': f'pid={os.getpid()} turn={turn}', 'usage': usage}}), flush=True)\n",
        encoding="utf-8",
    )
    fake_warm.chmod(0o755)
    monkeypatch.setattr("rat.warm_pool.shutil.which", lambda _b: str(fake_warm))

    pool = WarmProcessPool()
    try:
        r1, cr1 = pool.run_turn("s1", "agy", "agy-claude", tmp_path, None, None, "build", True, None, "hi", Budget())
        r2, cr2 = pool.run_turn("s1", "agy", "agy-claude", tmp_path, None, None, "build", True, "warm-conv-1", "next", Budget())
        assert r1.tokens == 30000 and cr1 == 0
        assert cr2 == 29900 and r2.tokens == 30300 and r2.uncached_tokens == 400
        assert r1.response_text.split()[0] == r2.response_text.split()[0]  # same PID
    finally:
        pool.close_all()


def test_cross_agent_missed_turns_sync(tmp_path: Path, monkeypatch) -> None:
    from rat.config import WakeupConfig
    from rat.outcomes import RouteDecision, TurnOutcome
    from rat.engine import WakeupEngine
    from rat.verifier import VerificationReport

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    seen: list[str] = []

    def fake_choose(prompt="", preferred=None, **_kw):
        return RouteDecision(preferred or "agy-claude", "test", ())

    def fake_once(agent, prompt, **_kw):
        seen.append(prompt)
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent, conversation_id="c-agy-1" if agent == "agy-claude" else None)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", f"ans from {agent}")

    monkeypatch.setattr(eng, "choose_agent", fake_choose)
    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()

    eng.execute_chat_turn("turn 1", tmp_path, "chat1", st, pinned_agent="agy-claude")
    eng.execute_chat_turn("turn 2", tmp_path, "chat1", st, pinned_agent="ollama")
    eng.execute_chat_turn("turn 3", tmp_path, "chat1", st, pinned_agent="agy-claude")
    assert "[MISSED TURNS FROM OTHER AGENTS]" in seen[-1]
    assert "turn 2" in seen[-1]


def test_activity_tree_formatting_and_same_repo_worktree_isolation(tmp_path: Path) -> None:
    from rat.adapters.agy import extract_agy_step
    from rat.runtime import format_step_phrase

    verb, h_sum, raw_d = extract_agy_step(
        "run_command",
        {"tool_info": {"parameters": {"CommandLine": "agy --help", "toolSummary": "Check CLI flags"}}},
        tmp_path,
    )
    assert verb == "run" and h_sum == "Check CLI flags" and raw_d == "agy --help"
    assert format_step_phrase(verb, h_sum, True) == "Running check CLI flags"
    assert format_step_phrase(verb, h_sum, False) == "Ran check CLI flags"


def test_five_signal_chat_health_syndromes() -> None:
    from rat.health import evaluate_chat_health
    from rat.store import SessionTurn

    # 1. Thrashing: same file edited 3x in last 4 turns with a correction
    d_app = "diff --git a/app.py b/app.py\n+++ b/app.py\n+x\n"
    t_thrash = [
        SessionTurn.make("agy-claude", "edit app.py", "done", "verified", diff=d_app, context_tokens=30_000),
        SessionTurn.make("agy-claude", "fix app.py", "done", "verified", diff=d_app, context_tokens=38_000),
        SessionTurn.make("agy-claude", "still wrong, fix app.py", "done", "verified", diff=d_app, context_tokens=46_000),
    ]
    h_th = evaluate_chat_health(t_thrash, cap=180_000)
    assert h_th.level == "rot" and h_th.syndrome == "thrashing" and h_th.thrash_file == "app.py"

    # 2. Sludge: 4+ short turns carrying 135k hidden tool context
    t_sludge = [
        SessionTurn.make("agy-claude", "hi", "ok", "verified", context_tokens=40_000),
        SessionTurn.make("agy-claude", "check", "ok", "verified", context_tokens=75_000),
        SessionTurn.make("agy-claude", "more", "ok", "verified", context_tokens=105_000),
        SessionTurn.make("agy-claude", "next", "ok", "verified", context_tokens=135_000),
    ]
    h_sl = evaluate_chat_health(t_sludge, cap=180_000)
    assert h_sl.level == "rot" and h_sl.syndrome == "sludge" and h_sl.recommended_cmd == "/trim"
    assert h_sl.burn_per_turn > 0 and h_sl.est_turns_left is not None
    assert "sludge" in h_sl.pulse_badge()


def test_surgical_recovery_rewind_and_inplace_trim(tmp_path: Path) -> None:
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.store import SessionTurn

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    st = eng.store.load_state()
    cid = eng.store.create_chat(tmp_path, st, title="recovery")
    eng.store.set_conversation_id(tmp_path, "agy-claude", "conv-old-1", st, chat_id=cid)
    for i in range(4):
        eng.store.append_turn(
            tmp_path,
            SessionTurn.make("agy-claude", f"p{i}", f"r{i}", "verified", context_tokens=40_000 + i * 32_000),
            chat_id=cid,
        )

    # /trim keeps same chat_id, clears upstream conv_id, and restores health to ok
    before_t, after_t = eng.trim_chat(tmp_path, cid, st)
    assert before_t == 136_000 and after_t < 5_000
    assert eng.store.get_conversation_id(tmp_path, "agy-claude", st, chat_id=cid) is None
    h_after = eng.assess_chat_health(eng.store.load_turns(tmp_path, chat_id=cid))
    assert h_after.level == "ok" and h_after.score >= 85

    # /rewind pops last turn cleanly
    popped = eng.store.pop_turns(tmp_path, count=1, chat_id=cid)
    assert len(popped) == 1 and popped[0].agent == "trim"


def test_conversational_prompts_never_match_substring_symbols_or_hijack_submit(tmp_path: Path, monkeypatch) -> None:
    import asyncio
    from prompt_toolkit.completion import CompleteEvent
    from prompt_toolkit.document import Document
    from rich.console import Console
    from rat.commands import CommandContext, _build_completer
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.runtime import ExecutionManager
    from rat.session import SessionManager
    from rat.shell import _assist_and_submit_async
    from rat.token_diet import detect_local_action, scout_candidate_targets
    from rat.ui import ShellEventView

    # Reproduce exact verified-document-intake symbols that triggered substring false positives
    (tmp_path / "audits" / "real_handwriting").mkdir(parents=True)
    (tmp_path / "audits" / "verifier_coverage").mkdir(parents=True)
    (tmp_path / "audits" / "verifier_eval").mkdir(parents=True)
    (tmp_path / "audits" / "real_handwriting" / "analyze_real.py").write_text("def synthetic_side_b():\n    return 1\n")
    (tmp_path / "audits" / "verifier_coverage" / "audit.py").write_text("def best_strength():\n    return 2\n")
    (tmp_path / "audits" / "verifier_eval" / "run.py").write_text("def _other_date():\n    return 3\n\ndef _other_digits():\n    return 4\n")

    assert scout_candidate_targets("idk, làm the best", tmp_path) == []
    assert scout_candidate_targets("what is the other option", tmp_path) == []
    hits = scout_candidate_targets("fix synthetic_side_b", tmp_path)
    assert hits and hits[0].symbol == "synthetic_side_b"

    # Ambiguous single words must NOT hijack normal chat as local commands
    assert detect_local_action("status") is None
    assert detect_local_action("test") is None
    assert detect_local_action("git status") is not None
    assert detect_local_action("run pytest") is not None

    # @file#Symbol Tab-completion works on .py files
    monkeypatch.chdir(tmp_path)
    comp = _build_completer()
    doc = Document("@audits/real_handwriting/analyze_real.py#syn")
    completions = list(comp.get_completions(doc, CompleteEvent()))
    assert [c.text for c in completions] == ["@audits/real_handwriting/analyze_real.py#synthetic_side_b"]

    # _assist_and_submit_async must submit normal & code prompts directly without inline_select_async
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store)
    rt = ExecutionManager(eng, sm)
    view = ShellEventView(eng, sm, rt)
    ctx = CommandContext(eng, sm, rt, view, Console(), tmp_path, "c1")

    submitted: list[str] = []
    monkeypatch.setattr(rt, "submit", lambda _cwd, _cid, prompt, **_kw: (submitted.append(prompt) or ("started", None, [])))

    async def fail_select(*_a, **_kw):
        raise AssertionError("inline_select_async should not be called on normal chat submit")

    monkeypatch.setattr("rat.shell.inline_select_async", fail_select)
    asyncio.run(_assist_and_submit_async(ctx, "idk, làm the best"))
    asyncio.run(_assist_and_submit_async(ctx, "fix synthetic_side_b"))
    assert submitted == ["idk, làm the best", "fix synthetic_side_b"]


def test_multi_signal_scout_traceback_diff_callgraph_and_silent_radar(tmp_path: Path, monkeypatch) -> None:
    from rat.config import WakeupConfig
    from rat.outcomes import RouteDecision, TurnOutcome
    from rat.engine import WakeupEngine
    from rat.store import SessionTurn
    from rat.token_diet import build_repo_radar, scout_candidate_targets
    from rat.verifier import VerificationReport

    repo = _git_repo(tmp_path)
    (repo / "core.py").write_text(
        'def compute_vitality_score(turns):\n    """Compute chat health vitality score."""\n    return 95\n',
        encoding="utf-8",
    )
    (repo / "caller.py").write_text(
        "from core import compute_vitality_score\ndef render_status_bar(t):\n    return compute_vitality_score(t)\n",
        encoding="utf-8",
    )
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-m", "add core and caller"], cwd=repo, check=True, capture_output=True)

    # Uncommitted git diff hunk in core.py
    (repo / "core.py").write_text(
        'def compute_vitality_score(turns):\n    """Compute chat health vitality score."""\n    return 99\n',
        encoding="utf-8",
    )

    # 1. 1-hop caller enrichment
    hits_sym = scout_candidate_targets("check compute_vitality_score", repo)
    assert any(h.symbol == "compute_vitality_score" and h.source == "symbol" for h in hits_sym)
    assert any(h.symbol == "render_status_bar" and h.source == "caller" for h in hits_sym)

    # 2. Traceback signal
    hits_tb = scout_candidate_targets('Traceback: File "caller.py", line 3, in render_status_bar', repo)
    assert hits_tb and hits_tb[0].source == "traceback" and hits_tb[0].symbol == "render_status_bar"

    # 3. Ambient git diff signal (Ctrl+G with empty draft vs normal submit)
    assert scout_candidate_targets("", repo, include_ambient=False) == []
    hits_amb = scout_candidate_targets("", repo, include_ambient=True)
    assert any(h.source == "diff" and h.symbol == "compute_vitality_score" for h in hits_amb)

    # 4. Silent Repo Radar + multi-turn dedup
    r1, r1_hits, r1_saved = build_repo_radar("check compute_vitality_score", repo, [])
    assert "[REPO RADAR" in r1 and r1_hits and r1_saved > 0
    assert build_repo_radar("idk, làm the best", repo, []) == ("", [], 0)
    prev_turns = [SessionTurn.make("agy-claude", "check compute_vitality_score", "ok", "verified")]
    _r2, r2_hits, _ = build_repo_radar("why does compute_vitality_score return 99", repo, prev_turns)
    assert not any(h.symbol == "compute_vitality_score" for h in r2_hits)

    # 5. WakeupEngine.execute_chat_turn injects Radar into full_prompt but keeps stored turn clean
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    seen_prompts: list[str] = []
    monkeypatch.setattr(eng, "choose_agent", lambda **_kw: RouteDecision("agy-claude", "test", ()))

    def fake_once(agent, prompt, **_kw):
        seen_prompts.append(prompt)
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "ok")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    eng.execute_chat_turn("check compute_vitality_score", repo, "c_radar", st, pinned_agent="agy-claude")
    assert "[REPO RADAR" in seen_prompts[-1]
    stored = eng.store.load_turns(repo, chat_id="c_radar")
    assert stored[-1].prompt == "check compute_vitality_score"

    eng.execute_chat_turn("idk, làm the best", repo, "c_casual", st, pinned_agent="agy-claude")
    assert "[REPO RADAR" not in seen_prompts[-1]


def test_ui_translucent_toolbar_markdown_ledger_strip_and_git_branch(tmp_path: Path, monkeypatch) -> None:
    import os
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.ledger import SessionState, render_state_block
    from rat.session import SessionConfig
    from rat.store import SessionTurn
    from rat.ui import (
        _format_toolbar,
        _invalidate_toolbar_cache,
        _read_git_branch,
        format_header,
        render_markdown_ansi,
    )

    repo = _git_repo(tmp_path)
    sub = repo / "nested" / "pkg"
    sub.mkdir(parents=True)
    assert _read_git_branch(repo) == "main"
    assert _read_git_branch(sub) == "main"

    # Ledger block has blank line before closing tag and Markdown renderer strips internal tags
    st_block = render_state_block(SessionState(facts={"goal": "ship ui"}), "repo")
    assert st_block.startswith("[SESSION STATE LEDGER")
    assert "\n\n[/SESSION STATE LEDGER]" in st_block
    rendered = render_markdown_ansi("- item [/SESSION STATE LEDGER]\n\n[SESSION STATE LEDGER — repo]\n- ok")
    assert "SESSION STATE LEDGER" not in rendered

    # Responsive header & translucent-glass toolbar
    monkeypatch.setattr("shutil.get_terminal_size", lambda *_a, **_kw: os.terminal_size((140, 24)))
    monkeypatch.chdir(repo)
    _invalidate_toolbar_cache()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    eng.store.append_turn(repo, SessionTurn.make("agy-claude", "hi", "ok", "verified", tokens=72_000), chat_id="default")

    hdr = format_header(eng, repo, "default", SessionConfig(agent="agy-claude", mode="build"))
    assert "⎇ main" in hdr
    assert len(hdr.strip("\n").splitlines()) == 1 and "─" not in hdr  # one line, no rule under it

    bar = _format_toolbar(eng, "agy-claude", "default", project_dir=repo)
    assert "⎇" not in bar  # on main the branch is only in the header; off main the dock warns (below)
    assert "not synced" in bar
    assert "/quota sync" in bar
    assert "─" not in bar and "\n" not in bar
    assert "\033[2m" not in bar
    subprocess.run(["git", "checkout", "-q", "-b", "feat"], cwd=repo, check=True)
    _invalidate_toolbar_cache()
    assert "⎇ feat !" in _format_toolbar(eng, "agy-claude", "default", project_dir=repo)


def test_archived_chat_listing_restore_and_cross_chat_recall(tmp_path: Path) -> None:
    from rich.console import Console
    from rat.commands import CommandContext, dispatch_command
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.runtime import ExecutionManager
    from rat.session import SessionManager
    from rat.store import SessionTurn
    from rat.ui import ShellEventView

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    st = eng.store.load_state()
    old_cid = eng.store.create_chat(tmp_path, st, title="old auth bug")
    eng.store.append_turn(
        tmp_path,
        SessionTurn.make("agy-claude", "why did auth_locate7 miss 715?", "Fixed cover page filter", "verified"),
        chat_id=old_cid,
    )
    new_cid = eng.store.archive_chat(tmp_path, old_cid, st)
    assert new_cid != old_cid

    arch = eng.store.list_archived_chats(tmp_path)
    assert len(arch) == 1 and arch[0].chat_id == old_cid and arch[0].title == "old auth bug"

    ctx_pkt = eng.store.export_chat_context(tmp_path, old_cid)
    assert "[ARCHIVED CHAT CONTEXT: old auth bug" in ctx_pkt
    assert "auth_locate7" in ctx_pkt

    sm = SessionManager(eng.store, st)
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, new_cid)
    assert dispatch_command("/archived", ctx).handled
    assert dispatch_command("/recall old auth", ctx).handled
    new_ledger = eng.store.get_session_state(tmp_path, chat_id=new_cid)
    assert f"archived:{old_cid}" in new_ledger.facts

    restored = eng.store.unarchive_chat(tmp_path, old_cid, st)
    assert restored == old_cid and eng.store.list_archived_chats(tmp_path) == []


def test_per_model_effort_persistence_and_switching(tmp_path: Path, agent_bins) -> None:
    from rich.console import Console
    from rat.commands import CommandContext, dispatch_command
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.models import default_effort_for_model, get_model_effort
    from rat.runtime import ExecutionManager
    from rat.session import SessionManager
    from rat.ui import ShellEventView

    assert default_effort_for_model("agy-claude", "claude-opus-5-5-high") == "high"
    assert default_effort_for_model("agy-gemini", "gemini-4-neon-xhigh") == "xhigh"
    assert default_effort_for_model("claude", "opus", fallback="medium") == "medium"

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    st = eng.store.load_state()
    sm = SessionManager(eng.store, st)
    rt = ExecutionManager(eng, sm)
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), tmp_path, "default")

    assert dispatch_command("/agent claude", ctx).handled
    assert dispatch_command("/model opus", ctx).handled
    assert dispatch_command("/effort max", ctx).handled
    assert sm.get_config(tmp_path, "default").effort == "max"

    assert dispatch_command("/model haiku", ctx).handled
    assert dispatch_command("/effort low", ctx).handled
    assert sm.get_config(tmp_path, "default").effort == "low"

    # Switching back to opus restores its saved effort ("max"), not haiku's ("low").
    assert dispatch_command("/model opus", ctx).handled
    assert sm.get_config(tmp_path, "default").effort == "max"

    # Persists across store reload.
    reloaded = eng.store.load_state()
    assert get_model_effort(reloaded, "claude", "opus") == "max"
    assert get_model_effort(reloaded, "claude", "haiku") == "low"


def test_thrashing_needs_reverted_lines_or_trouble() -> None:
    from rat.health import evaluate_chat_health
    from rat.store import SessionTurn

    def d(plus: str, minus: str = "") -> str:
        body = (f"-{minus}\n" if minus else "") + f"+{plus}\n"
        return f"diff --git a/HANDOFF.md b/HANDOFF.md\n--- a/HANDOFF.md\n+++ b/HANDOFF.md\n{body}"

    # Same notes file updated every turn, user agreeing, nothing taken back: not thrashing.
    calm = [
        SessionTurn.make("claude_code", f"step {i}, commit it", "done", "verified", diff=d(f"progress note {i}"))
        for i in range(4)
    ]
    h = evaluate_chat_health(calm, cap=180_000)
    assert h.syndrome != "thrashing" and h.thrash_count == 0

    # A later turn removes a line an earlier turn added, three times over: real thrashing.
    flip = [
        SessionTurn.make("claude_code", "a", "done", "verified", diff=d("timeout = 30")),
        SessionTurn.make("claude_code", "b", "done", "verified", diff=d("timeout = 60", "timeout = 30")),
        SessionTurn.make("claude_code", "c", "done", "verified", diff=d("timeout = 30", "timeout = 60")),
    ]
    h2 = evaluate_chat_health(flip, cap=180_000)
    assert h2.syndrome == "thrashing" and h2.thrash_file == "HANDOFF.md" and h2.thrash_count == 3
