"""Tests for Lever 2 (Auto Architect -> Builder) and Lever 3 (Zone-A Repo Digest, Auto-Lessons, Quiet Radar)."""
from __future__ import annotations

from pathlib import Path

from rat import token_diet_radar as radar_mod
from rat.adapters.base import AgentResult
from rat.application import RatApplication
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.execution_contracts import ExecutionRequest
from rat.outcomes import RouteDecision, TurnOutcome
from rat.prompt_cache import clear_session_fingerprints
from rat.store import SessionTurn
from rat.verifier import VerificationReport


def test_auto_architect_runs_top_brain_plan_then_workhorse_build_and_saves_clean_prompt(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    monkeypatch.setenv("RAT_LADDER", "off")
    monkeypatch.delenv("RAT_AUTO_ARCHITECT", raising=False)

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("claude", "t", ()))

    calls: list[dict] = []

    def fake_once(agent, prompt, workdir=None, model=None, mode="build", on_delta=None, **_kw):
        calls.append({"agent": agent, "prompt": prompt, "model": model, "mode": mode, "has_delta": on_delta is not None})
        if mode == "plan":
            txt = "1. Update ecp/power_governor.py and android/MainActivity.kt.\n2. Preserve ControlDirective ABI.\n3. Run pytest."
        else:
            if on_delta is not None:
                on_delta("Implemented across Python and Kotlin.")
            txt = "Implemented across Python and Kotlin."
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent, conversation_id="conv-1")
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", txt)

    monkeypatch.setattr(eng, "execute_once", fake_once)
    app = RatApplication(eng)
    st = eng.store.load_state()
    events = []

    complex_prompt = "tối ưu kiến trúc khi chạy đồng thời nhiều model on-device across Python and Kotlin"
    resp = app.execute(
        ExecutionRequest("chat_turn", complex_prompt, tmp_path, chat_id="c-arch", state=st),
        on_event=events.append,
    )
    assert resp.ok
    assert len(calls) == 2
    assert calls[0]["model"] == "opus" and calls[0]["mode"] == "plan" and not calls[0]["has_delta"]
    assert calls[1]["model"] == "sonnet" and calls[1]["mode"] == "build" and calls[1]["has_delta"]
    assert "[ARCHITECT BLUEPRINT]" in calls[1]["prompt"]
    assert "MainActivity.kt" in calls[1]["prompt"]

    # Saved user prompt in chat history remains clean (no blueprint wrapper leaked into user bubble)
    saved = eng.store.load_turns(tmp_path, chat_id="c-arch")
    assert len(saved) == 1 and saved[0].prompt == complex_prompt

    # Routine task, pinned model, or RAT_AUTO_ARCHITECT=0 runs single-pass directly
    calls.clear()
    app.execute(ExecutionRequest("chat_turn", "add a docstring to foo", tmp_path, chat_id="c-arch", state=st))
    assert len(calls) == 1 and calls[0]["mode"] == "build"

    calls.clear()
    app.execute(ExecutionRequest("chat_turn", complex_prompt, tmp_path, chat_id="c-pin", state=st, model="sonnet"))
    assert len(calls) == 1 and calls[0]["model"] == "sonnet"

    calls.clear()
    monkeypatch.setenv("RAT_AUTO_ARCHITECT", "0")
    app.execute(ExecutionRequest("chat_turn", complex_prompt, tmp_path, chat_id="c-off", state=st))
    assert len(calls) == 1


def test_auto_architect_falls_back_cleanly_when_plan_pass_fails(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("WAKEUP_NO_ASSIST", "1")
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    monkeypatch.setenv("RAT_LADDER", "off")
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("agy-gemini", "t", ()))

    calls: list[tuple[str | None, str]] = []

    def fake_once(agent, prompt, workdir=None, model=None, mode="build", **_kw):
        calls.append((model, mode))
        if mode == "plan":
            res = AgentResult(stdout="", stderr="quota hit", exit_code=1, diff="", agent_name=agent)
            return TurnOutcome("t", res, VerificationReport(status="rejected"), tmp_path / "raw", "")
        res = AgentResult(stdout="ok", stderr="", exit_code=0, diff="", agent_name=agent, conversation_id="c-1")
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "Fallback succeeded.")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    resp = RatApplication(eng).execute(
        ExecutionRequest("chat_turn", "refactor architecture across the entire codebase", tmp_path, chat_id="c-fb",
                         state=eng.store.load_state())
    )
    assert resp.ok and resp.payload["outcome"]["response"] == "Fallback succeeded."
    assert calls[0] == ("gemini-4-neon-high", "plan")
    assert calls[1][1] == "build"


def test_zone_a_repo_digest_and_auto_lessons_are_deduped_on_resumed_turns(tmp_path: Path, monkeypatch) -> None:
    clear_session_fingerprints()
    monkeypatch.delenv("WAKEUP_NO_ASSIST", raising=False)
    monkeypatch.delenv("RAT_REPO_DIGEST", raising=False)
    monkeypatch.delenv("RAT_AUTO_LESSONS", raising=False)
    monkeypatch.setenv("RAT_FIX_CHECK", "0")
    monkeypatch.setenv("RAT_LADDER", "off")

    repo = tmp_path / "ecp-repo"
    (repo / "ecp").mkdir(parents=True)
    (repo / "android").mkdir(parents=True)
    (repo / "pyproject.toml").write_text("[project]\nname='ecp'\n")
    (repo / "ecp" / "power_governor.py").write_text("def gate(): return True\n")
    (repo / "android" / "MainActivity.kt").write_text("class MainActivity {}\n")

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    monkeypatch.setattr(eng, "choose_agent", lambda prompt="", preferred=None, **_kw: RouteDecision("agy-claude", "t", ()))

    prompts: list[str] = []
    next_diff = ""

    def fake_once(agent, prompt, conversation_id=None, **_kw):
        prompts.append(prompt)
        res = AgentResult(
            stdout="ok", stderr="", exit_code=0, diff=next_diff, agent_name=agent,
            conversation_id=conversation_id or f"conv-{len(prompts)}",
        )
        return TurnOutcome("t", res, VerificationReport(status="verified"), tmp_path / "raw", "Updated.")

    monkeypatch.setattr(eng, "execute_once", fake_once)
    st = eng.store.load_state()

    # Turn 1: fresh thread receives Zone-A Repo Digest showing both ecp/ and android/
    eng.execute_chat_turn("inspect gating", repo, "chat-1", st, pinned_agent="agy-claude", extract_state=False)
    assert "[REPO DIGEST" in prompts[0]
    assert "ecp/" in prompts[0] and "android/" in prompts[0]

    # Turn 2: resumed thread deduplicates unchanged Zone-A Repo Digest (0 repeated tokens)
    eng.execute_chat_turn("continue checking", repo, "chat-1", st, pinned_agent="agy-claude", extract_state=False)
    assert "[REPO DIGEST" not in prompts[1]

    # Turn 3: user pushes back with a correction and edits MainActivity.kt -> lesson auto-saved
    next_diff = "diff --git a/android/MainActivity.kt b/android/MainActivity.kt\n+++ b/android/MainActivity.kt\n@@ -1 +1 @@\n+// gated\n"
    eng.execute_chat_turn(
        "sai rồi, phải cập nhật cả MainActivity.kt bên Android khi đổi ControlDirective",
        repo, "chat-1", st, pinned_agent="agy-claude", extract_state=False,
    )

    # New chat in the same repo automatically starts with the learned lesson in Zone A!
    next_diff = ""
    eng.execute_chat_turn("add thermal throttle", repo, "chat-2", st, pinned_agent="agy-claude", extract_state=False)
    assert "[PROJECT LESSONS" in prompts[3]
    assert "MainActivity.kt" in prompts[3]


def test_resumed_plain_prose_skips_repo_radar_scouting(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "mod.py").write_text("def display_hearing_text():\n    return 1\n")
    scouted = 0
    orig_scout = radar_mod.scout_candidate_targets

    def counted_scout(*a, **kw):
        nonlocal scouted
        scouted += 1
        return orig_scout(*a, **kw)

    monkeypatch.setattr(radar_mod, "scout_candidate_targets", counted_scout)
    history = [SessionTurn.make("agy-gemini", "hi", "ok", "verified")]

    # Resumed plain prose without code identifiers/paths/tracebacks does zero AST scouting
    blk, hits, _ = radar_mod.build_repo_radar(
        "hearing aid by displaying text on eyeglass họ đang muốn làm cái này, bạn nghĩ sao",
        tmp_path,
        recent_turns=history,
    )
    assert blk == "" and hits == [] and scouted == 0

    # Explicit code symbol on resumed turn still scouts and finds the symbol
    blk2, hits2, _ = radar_mod.build_repo_radar(
        "check `display_hearing_text` behavior",
        tmp_path,
        recent_turns=history,
    )
    assert scouted == 1 and hits2 and "mod.py" in blk2
