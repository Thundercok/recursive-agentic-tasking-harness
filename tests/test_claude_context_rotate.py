"""Claude context size counts cached input; long resumed chats rotate to a fresh one."""
from __future__ import annotations

from agent_p_core.adapters.claude_code import _context_size
from agent_p_core.config import WakeupConfig
from agent_p_core.subchat import parent_profile, sub_profile
from agent_p_core.store import WakeupState, WorkspaceStore


def test_context_size_counts_cache_reads():
    usage = {"input_tokens": 3, "cache_creation_input_tokens": 1200, "cache_read_input_tokens": 190_000, "output_tokens": 400}
    assert _context_size(usage) == (191_603, 190_000)


def test_context_size_handles_junk():
    assert _context_size(None) == (None, 0)
    assert _context_size({"input_tokens": "x"}) == (None, 0)


def test_rotate_limit_env(monkeypatch):
    monkeypatch.delenv("AGENT_P_ROTATE_TOKENS", raising=False)
    monkeypatch.delenv("AGENT_P_SUB_ROTATE_TOKENS", raising=False)
    assert parent_profile().rotate_tokens == 120_000
    assert sub_profile().rotate_tokens == 30_000
    monkeypatch.setenv("AGENT_P_ROTATE_TOKENS", "0")
    assert parent_profile().rotate_tokens == 0
    monkeypatch.setenv("AGENT_P_ROTATE_TOKENS", "junk")
    assert parent_profile().rotate_tokens == 120_000
    monkeypatch.setenv("AGENT_P_SUB_ROTATE_TOKENS", "5000")
    assert sub_profile().rotate_tokens == 5000


def test_clear_conversation_id_keeps_other_agents(tmp_path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "proj"
    proj.mkdir()
    st = WakeupState()
    store.set_conversation_id(proj, "claude", "c-1", st, chat_id="x")
    store.set_conversation_id(proj, "agy", "a-1", st, chat_id="x")
    store.set_synced_turn_count(proj, "claude", 7, st, chat_id="x")
    store.clear_conversation_id(proj, "claude", st, chat_id="x")
    assert store.get_conversation_id(proj, "claude", st, chat_id="x") is None
    assert store.get_synced_turn_count(proj, "claude", st, chat_id="x") == 0
    assert store.get_conversation_id(proj, "agy", st, chat_id="x") == "a-1"


def test_engine_rotates_big_claude_chat(tmp_path, monkeypatch):
    from agent_p_core.adapters.base import AgentResult
    from agent_p_core.engine import WakeupEngine
    from agent_p_core.outcomes import RouteDecision, TurnOutcome
    from agent_p_core.verifier import VerificationReport

    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("AGENT_P_ROTATE_TOKENS", "100000")
    monkeypatch.setenv("AGENT_P_FIX_CHECK", "0")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("claude", "t", ()))
    sizes = iter([150_000, 40_000])
    convs: list = []

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        convs.append((conversation_id, prompt))
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent, context_tokens=next(sizes),
                          conversation_id="conv-new" if conversation_id == "__NEW__" else conversation_id)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", f"ans {len(convs)}")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()
    eng.store.set_conversation_id(tmp_path, "claude", "conv-old", st, chat_id="c1")
    first = eng.execute_chat_turn("turn 1", tmp_path, "c1", st, pinned_agent="claude", extract_state=False)
    assert convs[0][0] == "conv-old" and first.rotated_from_tokens == 0
    second = eng.execute_chat_turn("turn 2", tmp_path, "c1", st, pinned_agent="claude", extract_state=False)
    assert convs[1][0] == "__NEW__"  # fresh CLI chat
    assert "turn 1" in convs[1][1] and "ans 1" in convs[1][1]  # rebuilt from agent_p's own turns
    assert second.rotated_from_tokens == 150_000


def test_mcp_args_project_only(tmp_path, monkeypatch):
    from agent_p_core.adapters.claude_code import _mcp_args

    monkeypatch.delenv("AGENT_P_CLAUDE_MCP", raising=False)
    assert _mcp_args(tmp_path) == ["--strict-mcp-config"]
    (tmp_path / ".mcp.json").write_text("{}")
    assert _mcp_args(tmp_path) == ["--strict-mcp-config", "--mcp-config", str(tmp_path / ".mcp.json")]
    monkeypatch.setenv("AGENT_P_CLAUDE_MCP", "1")
    assert _mcp_args(tmp_path) == []


def test_agy_step_usage_is_context():
    from agent_p_core.adapters.base import context_from_usage

    # agy step_update usage: input is the uncached part; cached prompt is reported apart.
    u = {"input_tokens": 3040, "output_tokens": 286, "thinking_tokens": 152, "cache_read_tokens": 48620,
         "total_tokens": 3326}
    assert context_from_usage(u) == 3040 + 286 + 48620
    assert context_from_usage({}) is None


def test_meter_hidden_when_size_unknown():
    from agent_p_core.health import evaluate_chat_health
    from agent_p_core.store import SessionTurn

    turns = [SessionTurn.make("gemini", "hi", "ok", "verified", tokens=None)]
    h = evaluate_chat_health(turns, cap=180_000)
    assert not h.tokens_exact and h.last_tokens == 0 and "ctx ?" in h.pulse_badge()


def test_trim_resets_known_size():
    from agent_p_core.health import evaluate_chat_health
    from agent_p_core.store import SessionTurn

    turns = [
        SessionTurn.make("claude", "a", "ok", "verified", context_tokens=150_000),
        SessionTurn.make("trim", "[TRIMMED]", "state", "verified", tokens=400),
    ]
    assert not evaluate_chat_health(turns, cap=180_000).tokens_exact
    turns.append(SessionTurn.make("claude", "b", "ok", "verified", context_tokens=30_000))
    assert evaluate_chat_health(turns, cap=180_000).last_tokens == 30_000


def test_new_chat_listed_while_first_turn_runs(tmp_path):
    from agent_p_core.store import WakeupState, WorkspaceStore

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "proj"
    proj.mkdir()
    st = WakeupState()
    a = store.create_chat(proj, st)
    b = store.create_chat(proj, st)
    store.ensure_chat(proj, a, "fix the parser\nmore")
    store.ensure_chat(proj, b, "write docs")
    store.set_active_chat(proj, a, st)  # user switched back to A while B's turn runs
    listed = {c.chat_id: c.title for c in store.list_chats(proj)}
    assert listed == {a: "fix the parser", b: "write docs"}


def test_background_turn_does_not_steal_active_chat(tmp_path, monkeypatch):
    from agent_p_core.adapters.base import AgentResult
    from agent_p_core.engine import WakeupEngine
    from agent_p_core.outcomes import RouteDecision, TurnOutcome
    from agent_p_core.verifier import VerificationReport

    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("AGENT_P_FIX_CHECK", "0")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("claude", "t", ()))
    monkeypatch.setattr(eng, "execute_once", lambda agent, prompt, **_kw: TurnOutcome(
        "t", AgentResult(stdout="", stderr="", exit_code=0, diff="", agent_name=agent),
        VerificationReport(status="verified"), tmp_path / "raw", "ok"))
    st = eng.store.load_state()
    eng.store.set_active_chat(tmp_path, "c-aaa", st)
    eng.execute_chat_turn("bg task", tmp_path, "c-bbb", st, pinned_agent="claude", extract_state=False)
    assert eng.store.get_active_chat(tmp_path, st) == "c-aaa"
