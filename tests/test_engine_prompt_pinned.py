"""Pins the exact prompt a chat turn sends, so moving prompt assembly out of engine.py changes nothing."""
from __future__ import annotations

from pathlib import Path

from agent_p_core.adapters.base import AgentResult
from agent_p_core.config import WakeupConfig
from agent_p_core.outcomes import RouteDecision, TurnOutcome
from agent_p_core.engine import WakeupEngine
from agent_p_core.verifier import VerificationReport

STYLE = ("[REPLY STYLE: Lead with the answer or outcome in 1-2 sentences. Then at most 5 short bullets. "
         "No preamble, no recap of every step. Skip narration between tool calls. "
         "Offer details instead of including them, unless asked. "
         "Keep each bullet under 12 words, with no bold title. "
         "When you need the user to decide or approve something, end with one block and ask nothing elsewhere: "
         "<ask> then the question on one line, then 2-4 options as lines '1. ...', mark your pick with a trailing *, "
         "then </ask>.]\n\n")


def _engine(tmp_path: Path, monkeypatch, seen: list[str]) -> WakeupEngine:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.delenv("WAKEUP_REPLY_STYLE", raising=False)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent",
                        lambda prompt="", preferred=None, **_kw: RouteDecision(preferred or "agy-claude", "t", ()))

    def fake_once(agent, prompt, **_kw):
        seen.append(prompt)
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent,
                          conversation_id="conv-1" if agent == "agy-claude" else None)
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", f"ans from {agent}")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    return eng


def test_fresh_chat_plan_mode_prompt(tmp_path: Path, monkeypatch) -> None:
    seen: list[str] = []
    eng = _engine(tmp_path, monkeypatch, seen)
    eng.execute_chat_turn("plan it", tmp_path, "c1", eng.store.load_state(), pinned_agent="agy-claude", mode="plan",
                          extract_state=False)
    assert seen[-1] == (STYLE + "[MODE: PLAN — Read-only planning mode. Analyze and propose a concrete step-by-step "
                        "plan. Do NOT modify files.]\n\nplan it")


def test_context_and_missed_turns_prompts(tmp_path: Path, monkeypatch) -> None:
    seen: list[str] = []
    eng = _engine(tmp_path, monkeypatch, seen)
    st = eng.store.load_state()
    eng.execute_chat_turn("turn 1", tmp_path, "c1", st, pinned_agent="agy-claude", extract_state=False)
    eng.execute_chat_turn("turn 2", tmp_path, "c1", st, pinned_agent="ollama", mode="ask", extract_state=False)
    eng.execute_chat_turn("turn 3", tmp_path, "c1", st, pinned_agent="agy-claude", mode="architect",
                          extract_state=False)
    assert seen[1] == (STYLE + "[MODE: ASK — Read-only Q&A mode. Answer concisely with file references. Do NOT modify "
                       "files.]\n\nConversation context from earlier turns in this project:\nUser: turn 1\n"
                       "Assistant (agy-claude): ans from agy-claude\n\nCurrent user request:\nturn 2")
    assert seen[2] == (STYLE + "[MODE: ARCHITECT — Read-only architecture mode. Focus on system design, interfaces, "
                       "and trade-offs. Switch to build mode when ready to edit.]\n\n[MISSED TURNS FROM OTHER AGENTS]\n"
                       "User: turn 2\nAssistant (ollama): ans from ollama\n[/MISSED TURNS]\n\nCurrent user request:\n"
                       "turn 3")
