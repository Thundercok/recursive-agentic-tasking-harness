"""1–9 instant jump shortcuts and persistent custom reordering for ^O chats and ^O ^P projects."""
from __future__ import annotations

import asyncio
import re
from pathlib import Path
from types import SimpleNamespace

from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.output import DummyOutput

from rat import subchat
from rat.commands import pickers
from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.picker import _build_select_app, _move_item, _number_map_for, _render_select_lines
from rat.session import SessionManager, session_key
from rat.store import SessionTurn, WorkspaceStore

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


def _plain(lines: list[str]) -> str:
    return _ANSI_RE.sub("", "\n".join(lines))


def _drive_select(keys: list[str], **kwargs) -> tuple[str | None, str]:
    async def _run() -> tuple[str | None, str]:
        with create_pipe_input() as inp:
            app = _build_select_app(**kwargs, input=inp, output=DummyOutput())
            for k in keys:
                inp.send_text(k)
            return await app.run_async()

    return asyncio.run(_run())


def test_number_shortcut_instant_jump_skips_fixed_rows() -> None:
    items = [
        ("__NEW__", "  + New chat"),
        ("c1", "alpha"),
        ("c2", "beta"),
        ("c3", "gamma"),
        ("__ARCHIVED__", "  Archived"),
    ]
    picked, pressed = _drive_select(
        ["2"],
        title="chats",
        items=items,
        number_shortcuts=True,
        fixed_keys=frozenset({"__NEW__", "__ARCHIVED__"}),
    )
    assert (picked, pressed) == ("c2", "")


def test_digits_filter_normally_once_query_is_non_empty() -> None:
    items = [
        ("c1", "alpha"),
        ("c2", "fix2 bug"),
        ("c3", "fix3 bug"),
    ]
    picked, pressed = _drive_select(
        ["f", "i", "x", "2", "\r"],
        title="chats",
        items=items,
        number_shortcuts=True,
    )
    assert (picked, pressed) == ("c2", "")


def test_live_reorder_persists_and_updates_number_slots() -> None:
    items = [
        ("__NEW__", "+ New"),
        ("c1", "first"),
        ("c2", "second"),
        ("c3", "third"),
        ("__ARCHIVED__", "Archived"),
    ]
    saved: list[list[str]] = []
    # Move down from __NEW__ (0 -> 1 -> 2 -> 3 = c3), move c3 up twice with ^K (\x0b) to slot 1, then press "1"
    picked, pressed = _drive_select(
        ["\x1b[B", "\x1b[B", "\x1b[B", "\x0b", "\x0b", "1"],
        title="chats",
        items=items,
        number_shortcuts=True,
        fixed_keys=frozenset({"__NEW__", "__ARCHIVED__"}),
        on_reorder=lambda order: saved.append(list(order)),
    )
    assert saved == [["c1", "c3", "c2"], ["c3", "c1", "c2"]]
    assert (picked, pressed) == ("c3", "")


def test_alt_arrow_and_shift_arrow_reorder_and_respect_boundaries() -> None:
    items = [
        ("__BROWSE__", "+ Browse"),
        ("p1", "proj1"),
        ("p2", "proj2"),
    ]
    saved: list[list[str]] = []
    # Select p1 (down), Shift+Down (\x1b[1;2B) moves p1 below p2, Alt+Up (\x1b[1;3A) moves it back, extra Alt+Up stops at __BROWSE__
    picked, _ = _drive_select(
        ["\x1b[B", "\x1b[1;2B", "\x1b[1;3A", "\x1b[1;3A", "1"],
        title="project",
        items=items,
        number_shortcuts=True,
        fixed_keys=frozenset({"__BROWSE__"}),
        on_reorder=lambda order: saved.append(list(order)),
    )
    assert saved == [["p2", "p1"], ["p1", "p2"]]
    assert picked == "p1"


def test_ctrl_r_resets_custom_order_live() -> None:
    items = [("c2", "second"), ("c1", "first")]
    reset_called = False

    def _reset() -> list[tuple[str, str]]:
        nonlocal reset_called
        reset_called = True
        return [("c1", "first"), ("c2", "second")]

    # ^R (\x12) restores [c1, c2], then pressing "1" jumps to c1
    picked, _ = _drive_select(
        ["\x12", "1"],
        title="chats",
        items=items,
        number_shortcuts=True,
        on_reorder=lambda _o: None,
        on_reset=_reset,
    )
    assert reset_called is True
    assert picked == "c1"


def test_move_item_and_render_numbers() -> None:
    plain = [("__NEW__", "+ New", "+ new"), ("c1", "alpha", "alpha"), ("c2", "beta", "beta")]
    fixed = frozenset({"__NEW__"})
    assert _number_map_for(plain, fixed) == {"c1": 1, "c2": 2}
    assert _move_item(plain, 0, 1, fixed) == (0, False)
    assert _move_item(plain, 1, -1, fixed) == (1, False)
    assert _move_item(plain, 1, 1, fixed) == (2, True)
    assert [k for k, _, _ in plain] == ["__NEW__", "c2", "c1"]

    rendered = _plain(
        _render_select_lines(
            "chats",
            "",
            [(k, lbl) for k, lbl, _ in plain],
            idx=1,
            max_visible=10,
            number_map=_number_map_for(plain, fixed),
            hint="1-9 · ⇧↑↓/^K^J move · Esc",
        )
    )
    assert "▸ 1 beta" in rendered
    assert "  2 alpha" in rendered
    assert "1-9 · ⇧↑↓/^K^J move · Esc" in rendered


def test_persistent_project_order_overrides_recency_and_survives_reload(tmp_path: Path) -> None:
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    state = store.load_state()
    p1, p2, p3, p4 = [(tmp_path / n).resolve() for n in ("alpha", "beta", "gamma", "delta")]
    for p in (p1, p2, p3, p4):
        p.mkdir()
    for p in (p1, p2, p3):
        store.add_project(p, state)

    # Pin custom order: alpha=1, beta=2, gamma=3
    store.set_project_order([p1, p2, p3], state)
    # Visiting gamma updates recent_projects, but must NOT shift gamma out of slot 3
    store.record_project_visit(p3, state)

    reloaded = store.load_state()
    assert store.discover_projects(reloaded) == [p1, p2, p3]
    assert store.resolve_project("1", reloaded) == p1
    assert store.resolve_project("3", reloaded) == p3

    # Adding a new project appends it after pinned slots without shifting 1–3
    store.add_project(p4, reloaded)
    assert store.discover_projects(reloaded) == [p1, p2, p3, p4]

    # Removing a project prunes it from project_order
    store.remove_project("beta", reloaded)
    reloaded2 = store.load_state()
    assert store.discover_projects(reloaded2) == [p1, p3, p4]
    assert str(p2) not in (reloaded2.project_order or [])

    # Clearing custom order returns to recency order
    store.set_project_order([], reloaded2)
    assert store.discover_projects(reloaded2)[0] == p4


def test_persistent_chat_order_overrides_autosort_and_prunes_archived(tmp_path: Path) -> None:
    p1 = (tmp_path / "p1").resolve()
    p2 = (tmp_path / "p2").resolve()
    p1.mkdir()
    p2.mkdir()
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())
    store.add_project(p1, sm.state)
    store.add_project(p2, sm.state)

    t1 = SessionTurn.make("claude", "first", "ok", "verified")
    t1.timestamp = "2026-01-01T00:00:00+00:00"
    t2 = SessionTurn.make("claude", "second", "ok", "verified")
    t2.timestamp = "2026-01-02T00:00:00+00:00"
    t3 = SessionTurn.make("claude", "third", "ok", "verified")
    t3.timestamp = "2026-01-03T00:00:00+00:00"
    store.append_turn(p1, t1, chat_id="c1")
    store.append_turn(p1, t2, chat_id="c2")
    store.append_turn(p2, t3, chat_id="c3")

    k1, k2, k3 = session_key(p1, "c1"), session_key(p1, "c2"), session_key(p2, "c3")
    store.set_chat_order([k1, k3, k2], sm.state)

    # Even if c2 is working and c3 is unread and p2 is current, custom order stays fixed
    sm.mark_unread(p2, "c3", True)
    child = subchat.create_subchat(store, p1, "c2", "sub")
    store.ensure_chat(p1, child, "sub")
    sm.mark_unread(p1, child, True)

    sm2 = SessionManager(store, store.load_state())
    listed = [s.session_key for s in sm2.list_all_sessions(p2, active_runs={k2: ("running", "tool")})]
    assert listed[:3] == [k1, k3, k2]
    assert listed[3] == session_key(p1, child)  # newly created unordered chat lands after pinned slots

    # Archiving a pinned chat prunes it from chat_order
    store.archive_chat(p1, "c1", sm2.state)
    reloaded = store.load_state()
    assert k1 not in (reloaded.chat_order or [])

    # Clearing chat_order restores auto-sort: what waits on you (unread c3) before what runs (c2)
    store.set_chat_order([], reloaded)
    sm3 = SessionManager(store, reloaded)
    auto_listed = [s.session_key for s in sm3.list_all_sessions(p1, active_runs={k2: ("running", "tool")})]
    assert auto_listed[0] == k3 and auto_listed.index(k3) < auto_listed.index(k2)


def test_picker_wrappers_wire_shortcuts_and_reorder_callbacks(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.chdir(tmp_path)
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sessions = SessionManager(eng.store)
    p1 = (tmp_path / "a").resolve()
    p2 = (tmp_path / "b").resolve()
    p1.mkdir()
    p2.mkdir()
    eng.store.add_project(p1, sessions.state)
    eng.store.add_project(p2, sessions.state)
    eng.store.append_turn(p1, SessionTurn.make("claude", "q1", "a1", "ok"), chat_id="c1")
    eng.store.append_turn(p1, SessionTurn.make("claude", "q2", "a2", "ok"), chat_id="c2")
    ctx = SimpleNamespace(
        engine=eng,
        sessions=sessions,
        cwd=p1,
        chat_id="c1",
        runtime=SimpleNamespace(active_statuses=lambda: {}, is_running=lambda _k: False),
        view=SimpleNamespace(enter_session=lambda *_a: None),
    )

    captured: list[dict] = []

    async def fake_select(title, items, **kw):
        captured.append({"title": title, "items": items, **kw})
        return None, ""

    monkeypatch.setattr(pickers, "inline_select_async", fake_select)
    asyncio.run(pickers.pick_and_switch_session_async(ctx))
    asyncio.run(pickers.pick_project_async(ctx))

    chat_call, proj_call = captured
    assert not chat_call.get("number_shortcuts")  # 1-9 clashed with typing to filter (control-room spec)
    assert "__NEW__" in chat_call["fixed_keys"]
    chat_call["on_reorder"]([session_key(p1, "c2"), session_key(p1, "c1")])
    assert eng.store.load_state().chat_order == [session_key(p1, "c2"), session_key(p1, "c1")]
    chat_call["on_reset"]()
    assert eng.store.load_state().chat_order == []

    assert proj_call["number_shortcuts"] is True
    assert "__BROWSE__" in proj_call["fixed_keys"]
    proj_call["on_reorder"]([str(p1), str(p2)])
    assert eng.store.load_state().project_order == [str(p1), str(p2)]
    proj_call["on_reset"]()
    assert eng.store.load_state().project_order == []


def test_list_can_open_on_a_given_row() -> None:
    items = [("__NEW__", "  + New chat"), ("c1", "alpha"), ("c2", "beta")]
    assert _drive_select(["\r"], title="t", items=items, initial_key="c2") == ("c2", "")
    assert _drive_select(["\t"], title="t", items=items, expect_keys=("tab",), initial_key="c1") == ("c1", "tab")
    assert _drive_select(["\r"], title="t", items=items, initial_key="gone") == ("__NEW__", "")


def test_list_header_fits_80_columns(monkeypatch) -> None:
    import shutil
    from os import terminal_size

    from rat.picker import _render_select_lines
    from rat.ui.theme import _vis_len

    monkeypatch.setattr(shutil, "get_terminal_size", lambda *a, **k: terminal_size((80, 24)))
    hint = "↑↓ · ⇧↑↓/^K^J move · ^R auto · Esc"
    head = _render_select_lines("chats (Tab reply · ^X archive · ^P projects)", "", [("a", "x")], 0, 10, hint=hint)[1]
    assert _vis_len(head) <= 79
    assert "chats (Tab reply" in _plain([head])
