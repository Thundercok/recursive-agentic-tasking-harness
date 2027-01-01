"""Pins the exact prompt a chat turn sends, so moving prompt assembly out of engine.py changes nothing."""
from __future__ import annotations

from pathlib import Path

from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import RouteDecision, TurnOutcome
from rat.engine import WakeupEngine
from rat.verifier import VerificationReport

STYLE = ("[REPLY STYLE: Lead with the direct answer or outcome. Keep replies concise and bite-sized — no walls of text, "
         "no filler preamble, and skip narration between tool calls. Include concrete evidence, file paths, "
         "and key trade-offs when reasoning or debugging instead of withholding details. "
         "When you need the user to decide or approve something, end with one block and ask nothing elsewhere: "
         "<ask> then the question on one line, then 2-4 options as lines '1. ...', mark your pick with a trailing *, "
         "then </ask>.]\n\n")


def _engine(tmp_path: Path, monkeypatch, seen: list[str]) -> WakeupEngine:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.delenv("WAKEUP_REPLY_STYLE", raising=False)
    monkeypatch.setenv("RAT_LADDER", "off")  # ladder defaults on and fires wherever agy is installed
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
    from rat.agents import turn_block

    ident = turn_block(eng.store, tmp_path, "c1", "plan it")
    assert seen[-1] == (STYLE + "[MODE: PLAN — Read-only planning mode. Analyze and propose a concrete step-by-step "
                        "plan. Do NOT modify files.]\n\n" + ident + "\n\nplan it")


def test_context_and_missed_turns_prompts(tmp_path: Path, monkeypatch) -> None:
    seen: list[str] = []
    eng = _engine(tmp_path, monkeypatch, seen)
    st = eng.store.load_state()
    eng.execute_chat_turn("turn 1", tmp_path, "c1", st, pinned_agent="agy-claude", extract_state=False)
    eng.execute_chat_turn("turn 2", tmp_path, "c1", st, pinned_agent="ollama", mode="ask", extract_state=False)
    eng.execute_chat_turn("turn 3", tmp_path, "c1", st, pinned_agent="agy-claude", mode="architect",
                          extract_state=False)
    from rat.agents import turn_block

    ident = turn_block(eng.store, tmp_path, "c1", "turn 2")
    assert seen[1].startswith(STYLE + ident + "\n\nConversation context from earlier turns in this project:")
    assert seen[1].index("[MODE: ASK — Read-only Q&A mode.") > seen[1].index("Assistant (agy-claude): ans from agy-claude")
    assert seen[1].endswith("Current user request:\nturn 2")
    ident3 = turn_block(eng.store, tmp_path, "c1", "turn 3")
    assert seen[2].startswith(ident3 + "\n\n[MISSED TURNS FROM OTHER AGENTS]")
    assert "[REPLY STYLE:" not in seen[2]
    assert seen[2].index("[MODE: ARCHITECT — Read-only architecture mode.") > seen[2].index("[/MISSED TURNS]")
    assert seen[2].endswith("Current user request:\nturn 3")


def test_resumed_thread_skips_unchanged_state_and_instructions(tmp_path: Path, monkeypatch) -> None:
    from rat.ledger import StateEvent
    from rat.prompt_cache import clear_session_fingerprints

    clear_session_fingerprints()
    (tmp_path / "AGENTS.md").write_text("Always run pytest before finishing.", encoding="utf-8")
    seen: list[str] = []
    eng = _engine(tmp_path, monkeypatch, seen)
    st = eng.store.load_state()
    eng.store.append_ledger_events(tmp_path, [StateEvent(turn=1, type="decision", key="db", value="sqlite", source="diff")], chat_id="c2")

    # Turn 1 (fresh): includes reply style, project instructions, and state ledger
    eng.execute_chat_turn("turn 1", tmp_path, "c2", st, pinned_agent="agy-claude", extract_state=False)
    assert "[REPLY STYLE:" in seen[0]
    assert "[PROJECT INSTRUCTIONS (AGENTS.md)]" in seen[0]
    assert "[SESSION STATE LEDGER" in seen[0]

    # Turn 2 (resumed, unchanged): skips reply style, instructions, and state ledger
    eng.execute_chat_turn("turn 2", tmp_path, "c2", st, pinned_agent="agy-claude", extract_state=False)
    assert "[REPLY STYLE:" not in seen[1]
    assert "[PROJECT INSTRUCTIONS" not in seen[1]
    assert "[SESSION STATE LEDGER" not in seen[1]
    assert (st.diet_stats or {}).get("dedup_saved_tokens", 0) > 0

    # Turn 3 (resumed, ledger changed): re-sends updated state ledger only
    eng.store.append_ledger_events(tmp_path, [StateEvent(turn=2, type="file_touched", key="a.py", value="a.py", source="diff")], chat_id="c2")
    eng.execute_chat_turn("turn 3", tmp_path, "c2", st, pinned_agent="agy-claude", extract_state=False)
    assert "[REPLY STYLE:" not in seen[2]
    assert "[PROJECT INSTRUCTIONS" not in seen[2]
    assert "[SESSION STATE LEDGER" in seen[2]

    # Turn 4 (resumed with bypass_diet=/raw): sends everything
    eng.execute_chat_turn("turn 4", tmp_path, "c2", st, pinned_agent="agy-claude", extract_state=False, bypass_diet=True)
    assert "[REPLY STYLE:" in seen[3]
    assert "[PROJECT INSTRUCTIONS (AGENTS.md)]" in seen[3]
    assert "[SESSION STATE LEDGER" in seen[3]
