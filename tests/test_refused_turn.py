"""A message the agent never saw, because its usage limit was empty, is not a failed turn."""
from __future__ import annotations

import subprocess
from dataclasses import replace

from rat.archive import ArchiveRoots, trash_entry
from rat.board import board
from rat.config import WakeupConfig
from rat.desk_turn import spell_out
from rat.health import evaluate_chat_health
from rat.line import line
from rat.quota_screen import PoolQuota
from rat.store import SessionTurn, WorkspaceStore
from rat.turns_left import _row

ASK = "Ready.\n<ask>\nShip it?\n1. Yes, ship *\n2. No\n</ask>"
LIMIT = "You've hit your monthly spend limit · raise it at https://claude.ai/settings/usage · your 5-hour limit resets 4:20am"


def _turn(prompt: str, response: str, verdict: str = "verified") -> SessionTurn:
    return SessionTurn.make("claude_code", prompt, response, verdict, model="sonnet")


def _chat(tmp_path, *turns: SessionTurn):
    repo = tmp_path / "app"
    repo.mkdir()
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = store.load_state()
    state.recent_projects = [str(repo)]
    store.save_state(state)
    for t in turns:
        store.append_turn(repo, t, chat_id="c-1")
    return store, state, repo


def test_only_the_limit_message_counts_as_refused() -> None:
    assert _turn("go", LIMIT, "rejected").refused
    assert _turn("go", "You've hit your 5-hour limit · resets 2am", "rejected").refused
    assert not _turn("go", "I ran it. You've hit your weekly limit is what the page says.", "rejected").refused
    assert not _turn("go", LIMIT).refused  # an answer that quotes it
    assert not replace(_turn("go", LIMIT, "rejected"), diff="+x").refused  # it did work first


def test_the_question_stays_open_after_a_refused_answer(tmp_path) -> None:
    store, state, repo = _chat(tmp_path, _turn("fix it", ASK), _turn("1", LIMIT, "rejected"), _turn("1", LIMIT, "rejected"))
    meta = store.list_chats(repo)[0]
    assert (meta.asks, meta.failed, meta.refused) == (True, False, True)
    session = next(s for s in board(store, repo, state)["sessions"] if s["id"] == "c-1")
    assert (session["status"], session["needsYouQuestion"]) == ("needs_you", "Ship it?")
    job = next(j for p in line(store, state)["projects"] for j in p["jobs"] if j["id"] == "c-1")
    assert (job["state"], job["question"]) == ("needs_you", "Ship it?")
    assert spell_out(store, repo, "c-1", "1") == "Yes, ship"


def test_refused_messages_say_nothing_about_the_chat() -> None:
    fine = [_turn("a", "Done."), _turn("b", "Done.")]
    health = evaluate_chat_health([*fine, *[_turn("go", LIMIT, "rejected")] * 4], 200_000)
    assert (health.level, health.on_track_pct) == ("ok", 100)


def test_a_chat_with_nothing_but_refusals_still_shows(tmp_path) -> None:
    store, _, repo = _chat(tmp_path, _turn("start", LIMIT, "rejected"))
    meta = store.list_chats(repo)[0]
    assert (meta.failed, meta.refused) == (True, True)


def test_a_nearly_empty_week_shows_without_an_estimate() -> None:
    q = PoolQuota("agy-gemini", 7.0, 100.0, "estimated", 60, 0, 9000.0, None, False, None, (), 15)
    row = _row(q, [], [], [], None, 1000.0)
    assert (row["nowPct"], row["refillAt"]) == (7.0, 10000)


def test_deleting_a_chat_moves_it_to_the_trash(tmp_path) -> None:
    roots = ArchiveRoots(claude=tmp_path / "c", antigravity=tmp_path / "a" / "brain", rat_state=tmp_path / "s", docs=tmp_path)
    logs = roots.antigravity / "conv-1" / "logs"
    logs.mkdir(parents=True)
    (logs / "transcript.jsonl").write_text("{}", encoding="utf-8")
    (tmp_path / "a" / "keep.txt").write_text("x", encoding="utf-8")
    trash = tmp_path / "trash"
    out = trash_entry("antigravity", "conv-1/logs/transcript.jsonl", roots=roots, trash=trash)
    assert out["ok"] and (trash / "conv-1" / "logs" / "transcript.jsonl").is_file()
    assert not (roots.antigravity / "conv-1").exists()
    for bad in ("../keep.txt", "conv-1/../../keep.txt", "", "gone/x.jsonl"):
        assert not trash_entry("antigravity", bad, roots=roots, trash=trash)["ok"]
    assert not trash_entry("docs", "keep.txt", roots=roots, trash=trash)["ok"]
    assert (tmp_path / "a" / "keep.txt").exists()
