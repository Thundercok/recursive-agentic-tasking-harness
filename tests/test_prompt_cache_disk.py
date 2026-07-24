"""The resume dedup must survive between turns: `rat.turn_host` runs every turn in a new process."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from rat import turn_context as tcx
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.health import evaluate_chat_health
from rat.outcomes import RouteDecision, TurnOutcome
from rat.prompt_cache import (
    clear_session_fingerprints,
    filter_unchanged_resumed_context,
    get_seen_radar_targets,
    record_radar_targets,
    record_resumed_context,
)
from rat.store import SessionTurn, WorkspaceStore
from rat.subchat import profile_for
from rat.token_diet import build_repo_radar
from rat.turn_budget import FailStreaks
from rat.verifier import VerificationReport
from rat.warm_pool import WarmProcessPool

REPO = Path(__file__).resolve().parents[1]
KEY = "slug:c1:claude:conv-1"


def _python(code: str, state_dir: Path) -> str:
    run = subprocess.run([sys.executable, "-c", code, str(state_dir)], cwd=REPO, capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    return run.stdout


def test_resumed_dedup_survives_across_separate_python_processes(tmp_path: Path) -> None:
    head = f"import sys\nfrom pathlib import Path\nfrom rat.prompt_cache import *\nd = Path(sys.argv[1])\nk = {KEY!r}\n"
    _python(head + (
        "from types import SimpleNamespace as N\n"
        "record_resumed_context(k, state_block='ledger v1', project_instructions='run pytest', state_dir=d)\n"
        "record_radar_targets(k, [N(rel_path='a.py', symbol='foo')], state_dir=d)\n"), tmp_path)
    out = _python(head + (
        "s, i, saved = filter_unchanged_resumed_context(\n"
        "    k, state_block='ledger v1', project_instructions='run pytest', state_dir=d)\n"
        "print([s, i, saved > 0, ('a.py', 'foo') in get_seen_radar_targets(k, state_dir=d)])\n"), tmp_path)
    assert out.strip() == "['', '', True, True]"


def test_a_change_made_by_another_process_wins_over_memory(tmp_path: Path) -> None:
    clear_session_fingerprints()
    record_resumed_context(KEY, state_block="A", state_dir=tmp_path)
    _python(f"import sys\nfrom pathlib import Path\nfrom rat.prompt_cache import record_resumed_context\n"
            f"record_resumed_context({KEY!r}, state_block='B', state_dir=Path(sys.argv[1]))\n", tmp_path)
    assert filter_unchanged_resumed_context(KEY, state_block="A", state_dir=tmp_path)[0] == "A"  # the thread saw B last
    assert filter_unchanged_resumed_context(KEY, state_block="B", state_dir=tmp_path)[0] == ""


@pytest.mark.parametrize("junk", ["{not json", "[]", '{"radar": 3, "state": []}', '{"radar": [1, ["a.py"], null]}'])
def test_corrupt_dedup_file_falls_back_cleanly(tmp_path: Path, junk: str) -> None:
    record_resumed_context(KEY, state_block="S", project_instructions="I", state_dir=tmp_path)
    [fp] = (tmp_path / "cache_dedup").glob("*.json")
    fp.write_text(junk, encoding="utf-8")
    assert filter_unchanged_resumed_context(KEY, state_block="S", project_instructions="I", state_dir=tmp_path) == ("S", "I", 0)
    assert get_seen_radar_targets(KEY, state_dir=tmp_path) == frozenset()
    record_radar_targets(KEY, [type("H", (), {"rel_path": "B.py", "symbol": "Bar"})()], state_dir=tmp_path)
    assert get_seen_radar_targets(KEY, state_dir=tmp_path) == {("b.py", "bar")}


def test_an_unwritable_state_dir_never_fails_a_turn(tmp_path: Path) -> None:
    blocked = tmp_path / "file"
    blocked.write_text("not a folder", encoding="utf-8")
    record_resumed_context(KEY, state_block="S", state_dir=blocked)
    assert filter_unchanged_resumed_context(KEY, state_block="S", state_dir=blocked) == ("S", "", 0)


# ── through the turn ────────────────────────────────────────────────────────

@pytest.fixture
def store(tmp_path: Path, monkeypatch) -> WorkspaceStore:
    monkeypatch.delenv("WAKEUP_NO_ASSIST", raising=False)
    clear_session_fingerprints()
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))


@pytest.fixture
def proj(tmp_path: Path) -> Path:
    p = tmp_path / "proj"
    p.mkdir()
    (p / "AGENTS.md").write_text("Run pytest.", encoding="utf-8")
    return p


def _resumed(store, proj, prompt: str):
    st = store.load_state()
    for i in (1, 2):
        store.append_turn(proj, SessionTurn.make(agent="claude", prompt=f"tidy billing totals {i}", response="done",
                                                 verdict="verified", diff="", tokens=10), chat_id="x")
    store.set_conversation_id(proj, "claude", "conv-1", st, chat_id="x")
    turns = store.load_turns(proj, chat_id="x")
    store.set_synced_turn_count(proj, "claude", len(turns), st, chat_id="x")
    return tcx.prepare_turn_context(
        store, WarmProcessPool(), proj, "x", st, "key", prompt, "build", RouteDecision("claude", "t", ()), turns, turns,
        profile_for(store, proj, "x"), evaluate_chat_health(turns, 200_000), lean=False, eff_bypass=False,
        ladder_plan=None, role="primary")


def _settle(store, proj, ctx, *, exit_code: int = 0, stopped: str | None = None) -> None:
    res = AgentResult(stdout="ok", stderr="", exit_code=exit_code, diff="", agent_name="claude",
                      conversation_id="conv-1", stopped_reason=stopped)
    tcx.settle_conversation(
        store, proj, store.load_state(), "x", "key", "claude",
        TurnOutcome("t", res, VerificationReport(status="verified"), Path("raw"), "ans"), conv_id="conv-1",
        cancelled=False, lean=False, fail_streaks=FailStreaks(), ledger_state_block=ctx.ledger_state_block,
        proj_instructions=ctx.proj_instructions, r_hits=ctx.r_hits)


def test_the_next_turn_process_does_not_resend_the_instructions(store, proj) -> None:
    ctx = _resumed(store, proj, "ok")
    assert "Run pytest." in ctx.full_prompt
    _settle(store, proj, ctx)
    clear_session_fingerprints()  # what a new process starts with
    assert "Run pytest." not in _resumed(store, proj, "ok").full_prompt


@pytest.mark.parametrize("exit_code,stopped,resent", [(1, None, True), (1, "turn_cap", False)])
def test_a_failed_turn_sends_the_instructions_again(store, proj, exit_code, stopped, resent) -> None:
    _settle(store, proj, _resumed(store, proj, "ok"), exit_code=exit_code, stopped=stopped)
    assert ("Run pytest." in _resumed(store, proj, "ok").full_prompt) is resent


def test_short_steering_reply_on_resumed_thread_skips_repo_radar(store, proj, monkeypatch) -> None:
    monkeypatch.setattr(tcx, "build_repo_radar", lambda *a, **k: pytest.fail("should not scan the repo on 'ok'"))
    assert _resumed(store, proj, "ok").radar_block == ""


def test_a_real_request_on_a_resumed_thread_still_gets_radar(store, proj, monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(tcx, "build_repo_radar", lambda p, *a, **k: calls.append(p) or build_repo_radar(p, *a, **k))
    _resumed(store, proj, "make the billing total round to two decimals everywhere")
    assert len(calls) == 1
