"""Subchats: /sub hands one job to a small chat whose result card lands in the parent."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from rat import subchat
from rat.commands.cmd_session import _cmd_sub
from rat.config import WakeupConfig
from rat.ledger import StateEvent
from rat.session import SessionConfig, SessionManager
from rat.store import SessionTurn, WakeupState, WorkspaceStore


def _store(tmp_path: Path) -> WorkspaceStore:
    return WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))


def _proj(tmp_path: Path) -> Path:
    p = (tmp_path / "p").resolve()
    p.mkdir()
    return p


def test_profiles_parent_longer_than_sub(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_ROTATE_TOKENS", raising=False)
    monkeypatch.delenv("RAT_SUB_ROTATE_TOKENS", raising=False)
    store, proj = _store(tmp_path), _proj(tmp_path)
    sub = subchat.create_subchat(store, proj, "c-main", "find the flaky test")
    par_p = subchat.profile_for(store, proj, "c-main")
    sub_p = subchat.profile_for(store, proj, sub)
    assert (par_p.kind, sub_p.kind) == ("parent", "sub")
    assert par_p.rotate_tokens > sub_p.rotate_tokens
    assert par_p.recent_window > sub_p.recent_window
    assert par_p.history_chars > sub_p.history_chars


def test_create_links_and_titles(tmp_path):
    store, proj = _store(tmp_path), _proj(tmp_path)
    sub = subchat.create_subchat(store, proj, "c-main", "read the build log\nmore detail")
    assert sub.startswith("s-")
    assert subchat.parent_of(store, proj, sub) == "c-main"
    assert subchat.parent_of(store, proj, "c-main") is None
    assert store.get_chat_title(proj, sub) == "↳ read the build log"
    assert subchat.load_links(store, proj)[sub]["status"] == "running"


def test_result_card_is_capped():
    card = subchat.result_card("s-1", "t", "x" * 10_000, ok=True)
    assert len(card) < subchat.CARD_MAX_CHARS + 200
    assert card.startswith("[SUBCHAT RESULT · done")
    assert "failed" in subchat.result_card("s-1", "t", "", ok=False)


def test_sub_command_starts_subchat_with_task_only(tmp_path, monkeypatch):
    store, proj = _store(tmp_path), _proj(tmp_path)
    sessions = SessionManager(store, WakeupState())
    sessions.set_config(proj, "c-main", SessionConfig(agent="claude", model="opus", mode="build", effort="high"))
    monkeypatch.setattr(subchat.shutil, "which", lambda _b: None)  # no agy: keep the parent's lane
    submitted: list = []
    ctx = SimpleNamespace(
        engine=SimpleNamespace(store=store), sessions=sessions, cwd=proj, chat_id="c-main",
        runtime=SimpleNamespace(submit=lambda p, c, prompt, config=None: submitted.append((c, prompt, config)) or ("started", None, [])),
    )
    _cmd_sub("/sub run the tests", ctx)
    assert ctx.chat_id == "c-main"  # parent stays active
    (cid, prompt, cfg), = submitted
    assert subchat.parent_of(store, proj, cid) == "c-main"
    assert "Job: run the tests" in prompt and "[SUBCHAT]" in prompt
    assert cfg.agent == "claude" and cfg.model == "opus" and cfg.effort == "low"

    # /sub from inside a subchat goes under it, down to the third level.
    ctx.chat_id = cid
    _cmd_sub("/sub second job", ctx)
    deepest = submitted[-1][0]
    assert subchat.parent_of(store, proj, deepest) == cid
    ctx.chat_id = deepest
    _cmd_sub("/sub third job", ctx)
    assert subchat.parent_of(store, proj, submitted[-1][0]) == cid


def test_sub_prefers_cheap_lane_when_agy_installed(tmp_path, monkeypatch):
    monkeypatch.setattr(subchat.shutil, "which", lambda _b: "/usr/bin/agy")
    assert subchat.sub_agent("claude") == "agy-cheap"


def test_result_delivered_to_parent(tmp_path):
    from rat.runtime import deliver_subchat_result

    store, proj = _store(tmp_path), _proj(tmp_path)
    sub = subchat.create_subchat(store, proj, "c-main", "summarize the log")
    outcome = SimpleNamespace(response_text="3 errors in foo.py", result=SimpleNamespace(exit_code=0))
    deliver_subchat_result(store, proj, sub, "↳ summarize the log", outcome, None)
    turns = store.load_turns(proj, chat_id="c-main")
    assert len(turns) == 1 and turns[0].agent == subchat.SUBCHAT_AGENT
    assert "3 errors in foo.py" in turns[0].response
    assert subchat.load_links(store, proj)[sub]["status"] == "done"

    # A normal chat's turn sends nothing anywhere.
    deliver_subchat_result(store, proj, "c-main", "main", outcome, None)
    assert len(store.load_turns(proj, chat_id="c-main")) == 1


def test_switcher_nests_subchat_under_parent(tmp_path):
    store, proj = _store(tmp_path), _proj(tmp_path)
    state = WakeupState()
    store.append_turn(proj, SessionTurn.make("claude", "parent q", "a", "ok"), chat_id="c-main")
    store.append_turn(proj, SessionTurn.make("claude", "other q", "a", "ok"), chat_id="c-other")
    sub = subchat.create_subchat(store, proj, "c-main", "job")
    store.append_turn(proj, SessionTurn.make("claude", "job", "a", "ok"), chat_id=sub)
    sessions = SessionManager(store, state)
    order = [s.chat_id for s in sessions.list_all_sessions(proj) if s.project_dir == proj]
    assert order.index(sub) == order.index("c-main") + 1


def test_subchat_prompt_gets_parent_notes_not_parent_chat(tmp_path, monkeypatch):
    """The engine gives a subchat its parent's state ledger, never the parent's turns."""
    from rat import engine as eng_mod
    from rat import turn_context

    store, proj = _store(tmp_path), _proj(tmp_path)
    store.append_turn(proj, SessionTurn.make("claude", "SECRET PARENT TALK", "a", "ok"), chat_id="c-main")
    store.append_ledger_events(proj, [StateEvent(turn=1, type="decision", key="db", value="use sqlite", source="user")], chat_id="c-main")
    sub = subchat.create_subchat(store, proj, "c-main", "job")
    captured: dict = {}

    def fake_build(prompt, recent, **kw):
        captured["recent"] = recent
        captured["state_block"] = kw.get("state_block", "")
        captured["max_chars"] = kw.get("max_chars")
        raise RuntimeError("stop")

    monkeypatch.setattr(turn_context, "build_contextual_prompt", fake_build)
    e = eng_mod.WakeupEngine.__new__(eng_mod.WakeupEngine)
    e.cfg, e.store, e.warm_pool = store.cfg, store, None  # no rotation in this turn, so the pool is never touched
    monkeypatch.setattr(e, "choose_agent", lambda **kw: SimpleNamespace(agent="ollama", triaged_local=False))
    try:
        e.execute_chat_turn("go", proj, sub, WakeupState())
    except RuntimeError:
        pass
    assert "use sqlite" in captured["state_block"]
    assert captured["recent"] == []
    assert captured["max_chars"] == subchat.sub_profile().history_chars
