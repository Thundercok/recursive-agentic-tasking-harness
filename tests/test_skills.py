"""Tests for reusable skills learned strictly from verified tool traces."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from rat.adapters.base import Budget
from rat.adapters.ollama import OllamaAdapter
from rat.config import WakeupConfig
from rat.skills import (
    extract_skill,
    format_skills_block,
    load_skills,
    match_skills,
    save_skill,
    skills_path_for,
)
from rat.tool_loop import ModelReply, ToolCall, ToolTraceEntry
from rat.turn_record import record_turn


def test_only_verified_runs_with_ok_steps_create_skills() -> None:
    ok_trace = [ToolTraceEntry(1, "run_command", {"cmd": "pytest -q"}, True, "1 passed", 0.2)]
    err_trace = [ToolTraceEntry(1, "run_command", {"cmd": "pytest -q"}, False, "failed", 0.2)]

    assert extract_skill("run tests", ok_trace, verdict="unverified") is None
    assert extract_skill("run tests", ok_trace, verdict="rejected") is None
    assert extract_skill("run tests", [], verdict="verified") is None
    assert extract_skill("run tests", err_trace, verdict="verified") is None

    skill = extract_skill("run tests", ok_trace, verdict="verified", agent="ollama-api")
    assert skill is not None
    assert skill.steps[0].tool == "run_command"
    assert skill.steps[0].args_hint == {"cmd": "pytest -q"}
    assert skill.verified_count == 1


def test_file_bodies_are_not_persisted_in_skills() -> None:
    secret_body = "API_KEY = 'super-secret-value'\nline2\nline3\n"
    trace = [
        ToolTraceEntry(1, "write_file", {"path": "cfg.py", "content": secret_body}, True, "ok", 0.1),
        ToolTraceEntry(2, "edit_file", {"path": "cfg.py", "old_text": "line2", "new_text": "secret2"}, True, "ok", 0.1),
    ]
    skill = extract_skill("create cfg.py", trace, verdict="verified")
    assert skill is not None
    blob = str(skill.to_dict())
    assert "super-secret-value" not in blob
    assert "secret2" not in blob
    assert skill.steps[0].args_hint == {"path": "cfg.py", "lines": 4}
    assert skill.steps[1].args_hint == {"path": "cfg.py", "old_lines": 1, "new_lines": 1}


def test_save_skill_reinforces_matching_signature(tmp_path: Path) -> None:
    path = tmp_path / "skills.json"
    trace = [ToolTraceEntry(1, "run_command", {"cmd": "pytest tests/test_skills.py"}, True, "ok", 0.1)]
    s1 = extract_skill("verify skills module", trace, verdict="verified")
    s2 = extract_skill("re-check skills tests", trace, verdict="verified")
    assert s1 is not None and s2 is not None
    assert s1.skill_id == s2.skill_id

    save_skill(path, s1)
    reinforced = save_skill(path, s2)
    assert reinforced.verified_count == 2
    loaded = load_skills(path)
    assert len(loaded) == 1
    assert loaded[0].verified_count == 2


def test_match_skills_and_format_block(tmp_path: Path) -> None:
    path = tmp_path / "skills.json"
    s_pytest = extract_skill(
        "run pytest verifier tests",
        [ToolTraceEntry(1, "run_command", {"cmd": "pytest tests/test_verifier_evidence.py"}, True, "ok", 0.1)],
        verdict="verified",
    )
    s_git = extract_skill(
        "check git status and diff",
        [ToolTraceEntry(1, "run_command", {"cmd": "git status -s"}, True, "ok", 0.1)],
        verdict="verified",
    )
    assert s_pytest is not None and s_git is not None
    save_skill(path, s_pytest)
    save_skill(path, s_git)

    hits = match_skills("run verifier tests with pytest", path)
    assert [h.skill_id for h in hits] == [s_pytest.skill_id]
    block = format_skills_block(hits)
    assert "[VERIFIED SKILLS" in block
    assert "run_command(pytest tests/test_verifier_evidence.py)" in block
    assert format_skills_block([]) == ""


def test_ollama_adapter_trace_records_verified_skill(tmp_path: Path, monkeypatch) -> None:
    state_dir = tmp_path / "state"
    cfg = WakeupConfig(state_dir=state_dir)
    workdir = tmp_path / "repo"
    workdir.mkdir()

    replies = iter([
        ModelReply(tool_calls=[ToolCall("write_file", {"path": "hello.txt", "content": "hi\n"})], tokens=10),
        ModelReply(tool_calls=[ToolCall("read_file", {"path": "hello.txt"})], tokens=10),
        ModelReply(text="Wrote and read hello.txt.", tokens=10),
    ])
    monkeypatch.setattr("rat.tool_loop.ollama_chat_caller", lambda model, endpoint, timeout: (lambda m, t: next(replies)))
    monkeypatch.setattr("rat.skills.load_config", lambda: cfg)

    res = OllamaAdapter(binary="nonexistent", model="qwen3:4b-instruct").run(
        "create hello.txt", workdir, Budget(max_steps=4, max_seconds=10)
    )
    assert len(res.tool_trace) == 2

    class _FakeStore:
        def _project_dir(self, *args, **kwargs): return tmp_path / "proj"
        def append_turn(self, *args, **kwargs): pass
        def load_turns(self, *args, **kwargs): return []
        def get_rolling_summary(self, *args, **kwargs): return (0, "")
        def set_rolling_summary(self, *args, **kwargs): pass
        def append_ledger_events(self, *args, **kwargs): pass

    outcome = SimpleNamespace(
        result=res,
        response_text=res.response_text,
        verdict=SimpleNamespace(status="verified", unsupported_claims=[]),
        check=None,
        turn_diff=None,
        raw_path=tmp_path / "raw.log",
        model="qwen3:4b-instruct",
        denied=[],
    )
    record_turn(
        _FakeStore(), None, workdir, "default", "create hello.txt", outcome, {},
        cancelled=False, extract_state=False,
    )
    saved = load_skills(skills_path_for(workdir, cfg=cfg))
    assert len(saved) == 1
    assert [st.tool for st in saved[0].steps] == ["write_file", "read_file"]
    assert "hi\n" not in str(saved[0].to_dict())


def test_prepare_turn_context_injects_matched_skills(tmp_path: Path, monkeypatch) -> None:
    from rat.health import ChatHealth
    from rat.outcomes import RouteDecision
    from rat.store import WakeupState
    from rat.turn_context import prepare_turn_context

    cfg = WakeupConfig(state_dir=tmp_path / "state")
    workdir = tmp_path / "repo"
    workdir.mkdir()
    monkeypatch.setattr("rat.skills.load_config", lambda: cfg)

    skill = extract_skill(
        "run pytest verifier tests",
        [ToolTraceEntry(1, "run_command", {"cmd": "pytest tests/test_verifier_evidence.py"}, True, "ok", 0.1)],
        verdict="verified",
    )
    assert skill is not None
    save_skill(skills_path_for(workdir, cfg=cfg), skill)

    class _FakeStateObj:
        def is_empty(self): return True
        files: list[str] = []

    class _FakeStore:
        def _project_dir(self, *args, **kwargs): return tmp_path / "proj"
        def get_conversation_id(self, *args, **kwargs): return None
        def get_session_state(self, *args, **kwargs): return _FakeStateObj()
        def get_rolling_summary(self, *args, **kwargs): return (0, "")

    profile = SimpleNamespace(recent_window=4, history_chars=4000)
    decision = RouteDecision(agent="ollama", reason="test", runtimes=())
    health = ChatHealth(
        level="ok", turns=0, corrections=0, recent_corrections=0, verifier_flags=0,
        last_tokens=0, total_tokens=0, token_cap=10000, remaining_tokens=10000,
        tokens_exact=False, reason="ok",
    )
    monkeypatch.delenv("RAT_NO_SKILLS", raising=False)
    ctx = prepare_turn_context(
        _FakeStore(), None, workdir, "default", WakeupState(), "chat",
        "run verifier tests with pytest", "auto", decision, [], [], profile,
        health,
        lean=True, eff_bypass=False, ladder_plan=None, role="primary",
    )
    assert "[VERIFIED SKILLS" in ctx.full_prompt
    assert "run_command(pytest tests/test_verifier_evidence.py)" in ctx.full_prompt

    monkeypatch.setenv("RAT_NO_SKILLS", "1")
    ctx_off = prepare_turn_context(
        _FakeStore(), None, workdir, "default", WakeupState(), "chat",
        "run verifier tests with pytest", "auto", decision, [], [], profile,
        health,
        lean=True, eff_bypass=False, ladder_plan=None, role="primary",
    )
    assert "[VERIFIED SKILLS" not in ctx_off.full_prompt


def test_skills_slash_command_list_show_rm_clear(tmp_path: Path, monkeypatch, capsys) -> None:
    from rat.commands.dispatch import dispatch_command
    from rat.commands.types import CommandContext

    cfg = WakeupConfig(state_dir=tmp_path / "state")
    workdir = tmp_path / "repo"
    workdir.mkdir()
    monkeypatch.setattr("rat.skills.load_config", lambda: cfg)

    s1 = extract_skill(
        "run pytest verifier tests",
        [ToolTraceEntry(1, "run_command", {"cmd": "pytest tests/test_verifier_evidence.py"}, True, "ok", 0.1)],
        verdict="verified",
        agent="ollama-api",
    )
    s2 = extract_skill(
        "check git status",
        [ToolTraceEntry(1, "run_command", {"cmd": "git status -s"}, True, "ok", 0.1)],
        verdict="verified",
        agent="ollama-api",
    )
    assert s1 is not None and s2 is not None
    path = skills_path_for(workdir, cfg=cfg)
    save_skill(path, s1)
    save_skill(path, s2)

    ctx = CommandContext(
        engine=SimpleNamespace(store=None), cwd=workdir, chat_id="default",
        sessions=None, runtime=None, view=None, console=None,
    )
    res = dispatch_command("/skills", ctx)
    assert res.handled
    out = capsys.readouterr().out
    assert "2 verified skill(s)" in out
    assert s1.skill_id[:8] in out and s2.skill_id[:8] in out

    dispatch_command("/skills show 1", ctx)
    show_out = capsys.readouterr().out
    assert "source: ollama-api" in show_out

    dispatch_command("/skills rm 1", ctx)
    rm_out = capsys.readouterr().out
    assert "deleted skill" in rm_out
    assert len(load_skills(path)) == 1

    dispatch_command("/skills clear", ctx)
    clear_out = capsys.readouterr().out
    assert "cleared 1 learned skill(s)" in clear_out
    assert load_skills(path) == []


def test_extract_stream_tool_trace_claude_and_agy() -> None:
    import json
    from rat.skills import extract_stream_tool_trace

    claude_stdout = "\n".join(json.dumps(e) for e in [
        {"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "pytest -q"}},
            {"type": "tool_use", "id": "t2", "name": "Bash", "input": {"command": "bad cmd"}},
        ]}},
        {"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": "t1", "is_error": False, "content": "ok"},
            {"type": "tool_result", "tool_use_id": "t2", "is_error": True, "content": "fail"},
        ]}},
    ])
    c_trace = extract_stream_tool_trace(claude_stdout)
    assert len(c_trace) == 2
    assert c_trace[0]["ok"] is True and c_trace[1]["ok"] is False
    c_skill = extract_skill("run tests", c_trace, verdict="verified", agent="claude")
    assert c_skill is not None
    assert len(c_skill.steps) == 1
    assert c_skill.steps[0].args_hint == {"cmd": "pytest -q"}

    agy_stdout = "\n".join(json.dumps(e) for e in [
        {"event": "step_update", "step_update": {"step_type": "tool", "state": "RUNNING", "tool_name": "run_command",
                                                 "tool_info": {"parameters": {"CommandLine": "pytest -q"}}}},
        {"event": "step_update", "step_update": {"step_type": "tool", "state": "DONE", "tool_name": "run_command",
                                                 "tool_info": {"parameters": {"CommandLine": "pytest -q"}}}},
        {"event": "step_update", "step_update": {"step_type": "tool", "state": "ERROR", "tool_name": "edit_file",
                                                 "tool_info": {"parameters": {"Path": "bad.py"}}}},
        {"event": "step_update", "step_update": {"step_type": "agent_response", "text_delta": "done"}},
    ])
    a_trace = extract_stream_tool_trace(agy_stdout)
    assert len(a_trace) == 2
    assert a_trace[0]["ok"] is True and a_trace[1]["ok"] is False
    a_skill = extract_skill("run tests", a_trace, verdict="verified", agent="agy-claude")
    assert a_skill is not None
    assert len(a_skill.steps) == 1
    assert a_skill.steps[0].args_hint == {"cmd": "pytest -q"}


def test_auto_prompts_acks_and_pastes_never_become_skills(tmp_path: Path) -> None:
    """Dec 2026 log: "Continue the same task..." (x15), "OK", "go", job notices and bare pastes filled the library and
    were injected into every prompt as VERIFIED SKILLS."""
    from rat.model_ladder import CONTINUE_PROMPT

    trace = [ToolTraceEntry(1, "run_command", {"cmd": "pytest -q"}, True, "1 passed", 0.2)]
    junk = [
        CONTINUE_PROMPT,
        "[JOB 148419f7 finished: exit 0 after 1.5 min]\nFull log: /x.log\n\nContinue the task.",
        "fix it\n\n[Escalated from haiku: evidence lacks tracebacks]",
        "<pasted id=0af472>",
        "OK", "go", "sure", "yes", "aight, do we have anything left?",
    ]
    for prompt in junk:
        assert extract_skill(prompt, trace, verdict="verified") is None, prompt
    assert extract_skill("run the verifier tests", trace, verdict="verified") is not None


def test_junk_skills_already_stored_are_not_matched(tmp_path: Path) -> None:
    from rat.model_ladder import CONTINUE_PROMPT
    from rat.skills import Skill, SkillStep, atomic_write_json

    path = tmp_path / "skills.json"
    bad = Skill(skill_id="aaa", title=CONTINUE_PROMPT, keywords=["pytest", "tests", "run"],
                steps=[SkillStep(tool="Bash", args_hint={"cmd": "pytest -q"}, ok=True)], verified_count=15)
    atomic_write_json(path, {"skills": [bad.to_dict()]})
    assert match_skills("run pytest tests", path) == []


def test_claude_turn_with_untracked_audit_still_learns_from_its_stream(tmp_path: Path, monkeypatch) -> None:
    import json

    from rat.adapters.base import AgentResult
    from rat.adapters.claude_code import _format_untracked_audit
    from rat.turn_record import record_turn

    cfg = WakeupConfig(state_dir=tmp_path / "state")
    workdir = tmp_path / "repo"
    workdir.mkdir()
    monkeypatch.setattr("rat.skills.load_config", lambda: cfg)
    stdout = json.dumps({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "t1", "name": "Write", "input": {"file_path": "src/new_mod.py", "content": "x=1\n"}},
    ]}})
    _, audit = _format_untracked_audit(["src/new_mod.py"], [])
    res = AgentResult(stdout=stdout, stderr="", exit_code=0, diff="", agent_name="claude", tool_trace=audit)

    class _FakeStore:
        def _project_dir(self, *args, **kwargs): return tmp_path / "proj"
        def append_turn(self, *args, **kwargs): pass
        def load_turns(self, *args, **kwargs): return []
        def get_rolling_summary(self, *args, **kwargs): return (0, "")
        def set_rolling_summary(self, *args, **kwargs): pass
        def append_ledger_events(self, *args, **kwargs): pass

    outcome = SimpleNamespace(
        result=res, response_text="added", verdict=SimpleNamespace(status="verified", unsupported_claims=[]),
        check=None, turn_diff=None, raw_path=tmp_path / "raw.log", model="sonnet", denied=[],
    )
    record_turn(_FakeStore(), None, workdir, "default", "add new module", outcome, {},
                cancelled=False, extract_state=False)
    saved = load_skills(skills_path_for(workdir, cfg=cfg))
    assert len(saved) == 1 and [st.tool for st in saved[0].steps] == ["Write"]


def _record_verified(tmp_path: Path, monkeypatch, request: str, reply: str) -> tuple[list[str], list[str], list[str]]:
    """Record a verified turn that edited a file. The skills saved, the replies read for the ledger, the ledger's files."""
    from rat import turn_record
    from rat.adapters.base import AgentResult
    from rat.outcomes import TurnOutcome
    from rat.store import WorkspaceStore
    from rat.verifier import VerificationReport

    cfg = WakeupConfig(state_dir=tmp_path / "state")
    workdir = tmp_path / "repo"
    workdir.mkdir()
    read: list[str] = []
    monkeypatch.setattr("rat.skills.load_config", lambda: cfg)
    monkeypatch.setattr(turn_record.shutil, "which", lambda name: "/bin/ollama")
    monkeypatch.setattr(turn_record.threading, "Thread", lambda target, daemon=None: SimpleNamespace(start=target))
    monkeypatch.setattr(turn_record, "extract_ollama_events", lambda request, response, **kw: read.append(response) or [])
    store = WorkspaceStore(cfg)
    res = AgentResult(stdout="", stderr="", exit_code=0, agent_name="ollama",
                      diff="diff --git a/a.py b/a.py\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-a\n+b\n",
                      tool_trace=[ToolTraceEntry(1, "run_command", {"cmd": "pytest -q"}, True, "1 passed", 0.2)])
    out = TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", reply)
    record_turn(store, None, workdir, "c", request, out, {}, cancelled=False, extract_state=True)
    return ([s.title for s in load_skills(skills_path_for(workdir, cfg=cfg))], read,
            list(store.get_session_state(workdir, chat_id="c").files))


def test_a_turn_that_worked_is_learned_from(tmp_path: Path, monkeypatch) -> None:
    request = "add a header to every page of the report"
    skills, read, files = _record_verified(tmp_path, monkeypatch, request, "Header added.")
    assert skills == [request] and read == ["Header added."] and files == ["a.py"]


def test_nothing_is_learned_from_a_turn_the_model_gave_back(tmp_path: Path, monkeypatch) -> None:
    skills, read, files = _record_verified(tmp_path, monkeypatch, "add a header to every page of the report", "ESCALATE: many documents")
    assert skills == [] and read == [] and files == ["a.py"]


def test_a_correction_is_no_skill_but_its_facts_are_kept(tmp_path: Path, monkeypatch) -> None:
    skills, read, files = _record_verified(tmp_path, monkeypatch, "you fucked this up pretty bad", "Restored the header.")
    assert skills == [] and read == ["Restored the header."] and files == ["a.py"]
