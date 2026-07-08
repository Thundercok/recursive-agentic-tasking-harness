"""turn_record.record_turn: what is written once a turn is over (turn, rolling summary, ledger)."""
from __future__ import annotations

from pathlib import Path

import pytest

from rat import turn_record
from rat.adapters.base import AgentResult
from rat.config import WakeupConfig
from rat.outcomes import TurnOutcome
from rat.store import WorkspaceStore
from rat.verifier import CheckResult, VerificationReport

DIFF = "diff --git a/io.py b/io.py\n--- a/io.py\n+++ b/io.py\n@@ -1 +1 @@\n-a\n+b\n"


class _SyncThread:
    def __init__(self, target, daemon=None) -> None:
        self._t = target

    def start(self) -> None:
        self._t()


@pytest.fixture(autouse=True)
def _sync(monkeypatch):
    monkeypatch.setattr(turn_record.threading, "Thread", _SyncThread)
    monkeypatch.setattr(turn_record, "fold_turns", lambda prev, aged, local_model=None: "S")
    monkeypatch.setattr(turn_record.shutil, "which", lambda name: None)  # no ollama: no background extraction


@pytest.fixture
def store(tmp_path: Path) -> WorkspaceStore:
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))


def _outcome(diff: str = "", text: str = "ans", exit_code: int = 0, status: str = "verified", check=None) -> TurnOutcome:
    res = AgentResult(stdout=text, stderr="", exit_code=exit_code, diff=diff, agent_name="claude", tokens=42,
                      context_tokens=900, cache_read_tokens=5)
    return TurnOutcome("t", res, VerificationReport(status=status), Path("raw"), text, check=check)


def _record(store, tmp_path, outcome, *, cancelled=False, extract_state=False):
    return turn_record.record_turn(
        store, "local-model", tmp_path, "c", "do it", outcome, {"total": 7},
        cancelled=cancelled, extract_state=extract_state,
    )


def test_a_finished_turn_is_appended_with_its_numbers(store, tmp_path) -> None:
    _record(store, tmp_path, _outcome(text="done"))
    (t,) = store.load_turns(tmp_path, chat_id="c")
    assert (t.agent, t.prompt, t.response, t.verdict, t.tokens, t.context_tokens) == ("claude", "do it", "done", "verified", 42, 900)
    assert t.breakdown == {"total": 7} and t.check_passed is None


def test_the_check_result_is_recorded(store, tmp_path) -> None:
    chk = CheckResult(cmd="x", exit_code=0, seconds=0.1, tail="")
    _record(store, tmp_path, _outcome(check=chk))
    assert store.load_turns(tmp_path, chat_id="c")[0].check_passed is True


def test_a_cancelled_turn_with_no_diff_is_not_recorded(store, tmp_path) -> None:
    assert _record(store, tmp_path, _outcome(), cancelled=True) == 0
    assert store.load_turns(tmp_path, chat_id="c") == []


def test_a_cancelled_turn_with_edits_is_kept_so_undo_can_find_them(store, tmp_path) -> None:
    _record(store, tmp_path, _outcome(diff=DIFF, text=""), cancelled=True)
    (t,) = store.load_turns(tmp_path, chat_id="c")
    assert t.verdict == "cancelled" and t.response == "(cancelled)" and t.diff == DIFF


def test_diff_files_land_in_the_ledger_and_the_count_is_returned(store, tmp_path) -> None:
    assert _record(store, tmp_path, _outcome(diff=DIFF)) == 1
    assert "io.py" in store.get_session_state(tmp_path, chat_id="c").files


def test_no_diff_means_no_ledger_events(store, tmp_path) -> None:
    assert _record(store, tmp_path, _outcome()) == 0


def test_ollama_extraction_runs_only_for_a_clean_turn_when_asked(store, tmp_path, monkeypatch) -> None:
    seen: list[int] = []
    monkeypatch.setattr(turn_record.shutil, "which", lambda name: "/bin/ollama")
    monkeypatch.setattr(turn_record, "extract_ollama_events", lambda *a, **kw: seen.append(kw["turn"]) or [])
    _record(store, tmp_path, _outcome(), extract_state=True)
    _record(store, tmp_path, _outcome(exit_code=1), extract_state=True)
    _record(store, tmp_path, _outcome(), extract_state=False)
    assert seen == [1]


def test_old_turns_are_folded_into_the_summary(store, tmp_path) -> None:
    from rat import subchat

    window = subchat.profile_for(store, tmp_path, "c").recent_window
    for _ in range(window + 2):
        _record(store, tmp_path, _outcome())
    assert store.get_rolling_summary(tmp_path, "c") == (2, "S")
