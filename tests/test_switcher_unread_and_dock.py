"""^O switcher visibility, unread count consistency, scroll hints, and dock run-alert isolation."""
from __future__ import annotations

import re
from pathlib import Path

from rat import subchat
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.picker import _render_select_lines
from rat.runlog import RunLogEntry, append_entry
from rat.runtime import ExecutionManager, TurnFinishedEvent
from rat.session import SessionManager, session_key
from rat.store import SessionTurn, WorkspaceStore
from rat.ui import ShellEventView, dock

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


def _plain(lines: list[str]) -> str:
    return _ANSI_RE.sub("", "\n".join(lines))


def test_archived_chat_is_never_counted_as_unread(tmp_path: Path) -> None:
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())
    store.append_turn(proj, SessionTurn.make("claude", "q1", "a1", "verified"), chat_id="c1")
    store.append_turn(proj, SessionTurn.make("claude", "q2", "a2", "verified"), chat_id="c2")
    store.set_active_chat(proj, "c1", sm.state)
    sm.mark_unread(proj, "c2", True)
    assert sm.unread_count(current_project=proj) == 1

    # Direct archive_chat clears unread even when archiving a non-active chat
    store.archive_chat(proj, "c2", sm.state)
    assert sm.unread_count() == 0
    assert sm.is_unread(proj, "c2") is False

    # Even a pre-existing stale unread key for an archived chat (e.g. from another process) is ignored
    sm.state.unread_sessions = [session_key(proj, "c2")]
    store.save_state(sm.state)
    sm2 = SessionManager(store, store.load_state())
    assert sm2.unread_count() == 0
    assert sm2.unread_count(current_project=proj) == 0
    assert sm2.is_unread(proj, "c2") is False

    # Re-marking an archived chat unread is a no-op
    sm2.mark_unread(proj, "c2", True)
    assert sm2.unread_count() == 0


def test_background_finish_on_archived_chat_does_not_mark_unread(tmp_path: Path) -> None:
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    view = ShellEventView(eng, sm, rt)

    eng.store.append_turn(proj, SessionTurn.make("claude", "q1", "a1", "verified"), chat_id="c1")
    eng.store.append_turn(proj, SessionTurn.make("claude", "q2", "a2", "verified"), chat_id="c2")
    eng.store.set_active_chat(proj, "c1", sm.state)
    eng.store.archive_chat(proj, "c2", sm.state)

    rt.event_queue.put(
        TurnFinishedEvent(
            session_key=session_key(proj, "c2"),
            project_dir=proj,
            chat_id="c2",
            title="archived chat",
            outcome=None,
            error=None,
            cancelled=False,
            had_streamed_output=False,
        )
    )
    out: list[str] = []
    view.drain_events(session_key(proj, "c1"), out.append)
    assert sm.unread_count() == 0
    assert "^O to switch" not in "\n".join(out)


def test_unread_and_running_zero_turn_chats_appear_in_switcher(tmp_path: Path) -> None:
    p1 = (tmp_path / "p1").resolve()
    p2 = (tmp_path / "p2").resolve()
    p1.mkdir()
    p2.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())

    # p2 was never visited yet; mark_unread adds it to recent_projects and list_all_sessions synthesizes the chat
    sm.mark_unread(p2, "c-new", True)
    sessions = sm.list_all_sessions(p1)
    by_key = {s.session_key: s for s in sessions}
    k = session_key(p2, "c-new")
    assert k in by_key
    assert by_key[k].status == "unread"
    assert sm.unread_count(current_project=p1) == 1


def test_recent_projects_keeps_more_than_twelve_and_remove_clears_unread(tmp_path: Path) -> None:
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    st = store.load_state()
    projs: list[Path] = []
    for i in range(15):
        p = (tmp_path / f"proj-{i:02d}").resolve()
        p.mkdir()
        projs.append(p)
        store.record_project_visit(p, st)

    reloaded = store.load_state()
    discovered = store.discover_projects(reloaded)
    assert len(discovered) == 15
    assert projs[0] in discovered

    sm = SessionManager(store, reloaded)
    sm.mark_unread(projs[0], "c-1", True)
    assert sm.unread_count(current_project=projs[-1]) == 1

    store.remove_project("proj-00", sm.state)
    assert sm.unread_count(current_project=projs[-1]) == 0


def test_unread_subchat_hoists_parent_group_to_top_of_switcher(tmp_path: Path) -> None:
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())

    # Older parent with a child subchat, plus a newer unrelated chat
    t_old = SessionTurn.make("claude", "old parent", "ok", "verified")
    t_old.timestamp = "2026-01-01T00:00:00+00:00"
    store.append_turn(proj, t_old, chat_id="c-parent")
    child = subchat.create_subchat(store, proj, "c-parent", "bg sub")
    store.ensure_chat(proj, child, "bg sub")

    t_new = SessionTurn.make("claude", "newer chat", "ok", "verified")
    t_new.timestamp = "2026-01-02T00:00:00+00:00"
    store.append_turn(proj, t_new, chat_id="c-newer")

    sm.mark_unread(proj, child, True)
    order = [s.chat_id for s in sm.list_all_sessions(proj)]
    assert order[:2] == ["c-parent", child]
    assert order[2] == "c-newer"


def test_inline_select_shows_scroll_indicators_past_max_visible() -> None:
    items = [(f"k{i}", f"chat {i}") for i in range(15)]

    top_text = _plain(_render_select_lines("chats", "", items, idx=0, max_visible=10))
    assert "↓ 5 more below" in top_text
    assert "more above" not in top_text

    mid_text = _plain(_render_select_lines("chats", "", items, idx=12, max_visible=10))
    assert "↑ 3 more above" in mid_text
    assert "↓ 2 more below" in mid_text

    end_text = _plain(_render_select_lines("chats", "", items, idx=14, max_visible=10))
    assert "↑ 5 more above" in end_text
    assert "more below" not in end_text


def test_dock_does_not_leak_empty_chat_key_failed_run_to_fresh_chat(tmp_path: Path) -> None:
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    cid = eng.store.create_chat(proj, sm.state)

    # /tree and `rat run` log rows with chat_key=""
    append_entry(
        eng.cfg.runlog_file,
        RunLogEntry("t-ollama", "ollama", "0.40", {}, None, 300.0, "rejected", [], chat_key=""),
    )
    dock._invalidate_toolbar_cache()
    bar = dock._format_toolbar(eng, "agy-gemini", cid, project_dir=proj, sessions=sm)
    assert "run failed" not in _ANSI_RE.sub("", bar)
    assert dock._read_last_run(eng.cfg, session_key(proj, cid)) is None
    # Unfiltered reads (chat_key=None) still see the newest entry
    assert dock._read_last_run(eng.cfg)["task_id"] == "t-ollama"


def test_dock_does_not_count_the_chat_on_screen_as_a_new_reply(tmp_path: Path) -> None:
    proj = (tmp_path / "p").resolve()
    proj.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())
    store.append_turn(proj, SessionTurn.make("claude", "q1", "a1", "verified"), chat_id="c1")
    store.append_turn(proj, SessionTurn.make("claude", "q2", "a2", "verified"), chat_id="c2")
    sm.mark_unread(proj, "c1", True)
    sm.mark_unread(proj, "c2", True)
    assert sm.unread_count(current_project=proj) == 2
    assert sm.unread_count(current_project=proj, exclude_chat=session_key(proj, "c1")) == 1
