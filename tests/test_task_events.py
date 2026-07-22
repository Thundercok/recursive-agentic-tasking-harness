"""The shell's task roster: TaskEvents from /tree in the event view, the dock, /tasks and the switcher.
(The bridge that publishes them is tested in test_tree.py.)"""
from __future__ import annotations

import queue
import re
from types import SimpleNamespace

from rat.runtime import TaskEvent
from rat.ui.events import ShellEventView


def test_shell_event_view_tracks_and_renders_task_events():
    q: queue.Queue = queue.Queue()
    runtime = SimpleNamespace(event_queue=q)
    view = ShellEventView(engine=None, sessions=None, runtime=runtime)  # type: ignore[arg-type]

    q.put(TaskEvent(session_key="s1", event_kind="task", goal="root", depth=0, status="pending"))
    q.put(TaskEvent(session_key="s1", event_kind="done", goal="root", depth=0, status="done", detail="ok"))

    written: list[str] = []
    assert view.drain_events("s1", written.append) is True
    assert "root" in view.task_activity["s1"]
    assert view.task_activity["s1"]["root"].status == "done"
    # "task" updates activity state silently; "done" renders one line into scrollback.
    assert len(written) == 1
    assert "root" in written[0]
    assert "ok" in written[0]


def test_quiet_task_event_updates_activity_without_printing():
    q: queue.Queue = queue.Queue()
    runtime = SimpleNamespace(event_queue=q)
    view = ShellEventView(engine=None, sessions=None, runtime=runtime)  # type: ignore[arg-type]

    q.put(TaskEvent(session_key="s1", event_kind="done", goal="a", depth=1, status="done", detail="ok", quiet=True))
    written: list[str] = []
    assert view.drain_events("s1", written.append) is True
    assert view.task_activity["s1"]["a"].status == "done"
    assert written == []


def test_dock_tasks_row_orders_active_first():
    from rat.ui.dock import _dock_tasks_row

    row = _dock_tasks_row({
        "a": TaskEvent(session_key="s1", event_kind="task", goal="a", depth=0, status="pending"),
        "b": TaskEvent(session_key="s1", event_kind="done", goal="b", depth=0, status="done"),
        "c": TaskEvent(session_key="s1", event_kind="done", goal="c", depth=0, status="failed"),
    })
    assert "1 active" in row
    assert "1 done" in row
    assert "1 failed" in row
    assert row.index("active") < row.index("done") < row.index("failed")
    assert _dock_tasks_row({}) == ""


def test_task_activity_persists_across_view_reload(tmp_path):
    q: queue.Queue = queue.Queue()
    engine = SimpleNamespace(cfg=SimpleNamespace(state_dir=tmp_path))
    runtime = SimpleNamespace(event_queue=q)
    view1 = ShellEventView(engine=engine, sessions=None, runtime=runtime)  # type: ignore[arg-type]

    q.put(TaskEvent(session_key="s1", event_kind="done", goal="alpha", depth=0, status="done", detail="ok", quiet=True))
    view1.drain_events("s1", lambda _s: None)
    assert (tmp_path / "task_activity.json").exists()

    view2 = ShellEventView(engine=engine, sessions=None, runtime=SimpleNamespace(event_queue=queue.Queue()))  # type: ignore[arg-type]
    assert "alpha" in view2.task_activity["s1"]
    assert view2.task_activity["s1"]["alpha"].status == "done"
    assert view2.task_activity["s1"]["alpha"].detail == "ok"


def test_cmd_tasks_renders_active_first(tmp_path, capsys):
    from rat.commands.cmd_session import _cmd_tasks
    from rat.session import session_key

    skey = session_key(tmp_path, "c1")
    view = SimpleNamespace(task_activity={
        skey: {
            "finished-job": TaskEvent(session_key=skey, event_kind="done", goal="finished-job", depth=0, status="done"),
            "active-job": TaskEvent(session_key=skey, event_kind="task", goal="active-job", depth=0, status="pending"),
            "broken-job": TaskEvent(session_key=skey, event_kind="done", goal="broken-job", depth=1, status="failed"),
        }
    })
    ctx = SimpleNamespace(cwd=tmp_path, chat_id="c1", view=view)
    _cmd_tasks("/tasks", ctx)
    out = capsys.readouterr().out
    assert out.index("active-job") < out.index("broken-job") < out.index("finished-job")


def test_switcher_rows_name_the_state_without_group_headers(tmp_path, monkeypatch):
    import asyncio
    from rat.commands import pickers

    def _s(key, status, title, q=0):
        return SimpleNamespace(
            session_key=key,
            project_dir=tmp_path,
            chat_id=key,
            title=title,
            status=status,
            queued_count=q,
            config=SimpleNamespace(agent="claude", model="", mode="agent"),
            last_agent="",
            last_model="",
            last_line="a reply",
            live_detail="",
            turns=1,
        )

    summaries = [  # list_all_sessions already sorts: what waits on you, then what runs, then the rest
        _s("s_need", "unread", "Unread chat"),
        _s("s_work", "working", "Busy chat"),
        _s("s_done", "ready", "Done chat"),
    ]
    ctx = SimpleNamespace(
        cwd=tmp_path,
        chat_id="s_done",
        sessions=SimpleNamespace(list_all_sessions=lambda *_a: summaries),
        runtime=SimpleNamespace(active_statuses=lambda: {}),
        engine=SimpleNamespace(store=SimpleNamespace(list_archived_chats=lambda _p: [])),
        view=SimpleNamespace(enter_session=lambda *_a: None),
    )
    captured = {}

    async def fake_select(title, items, **kw):
        captured["items"] = items
        captured["fixed_keys"] = kw["fixed_keys"]
        return None, ""

    monkeypatch.setattr(pickers, "inline_select_async", fake_select)
    asyncio.run(pickers.pick_and_switch_session_async(ctx))

    rows = [(k, re.sub(r"\x1b\[[0-9;]*m", "", lbl)) for k, lbl in captured["items"] if not k.startswith("__")]
    assert [k for k, _ in rows] == ["s_need", "s_work", "s_done"]  # one row each, in the listed order
    assert [lbl.split()[1] if lbl.startswith("▸") else lbl.split()[0] for _, lbl in rows] == ["unread", "working", "ready"]
    assert not any(k.startswith("__HDR") for k, _ in captured["items"])  # the status word replaced the headers


def test_task_history_records_immutable_attempts_and_survives_reload(tmp_path, capsys):
    from rat.commands.cmd_session import _cmd_tasks
    from rat.session import session_key

    skey = session_key(tmp_path, "c1")
    q: queue.Queue = queue.Queue()
    engine = SimpleNamespace(cfg=SimpleNamespace(state_dir=tmp_path))
    view1 = ShellEventView(engine=engine, sessions=None, runtime=SimpleNamespace(event_queue=q))  # type: ignore[arg-type]

    q.put(TaskEvent(session_key=skey, event_kind="task", goal="build", depth=0, status="pending", quiet=True))
    q.put(TaskEvent(session_key=skey, event_kind="done", goal="build", depth=0, status="failed", detail="boom", failure_kind="execution_failed", quiet=True))
    q.put(TaskEvent(session_key=skey, event_kind="done", goal="build", depth=0, status="done", detail="ok", replaced=True, quiet=True))
    view1.drain_events(skey, lambda _s: None)
    assert (tmp_path / "task_history.json").exists()

    view2 = ShellEventView(engine=engine, sessions=None, runtime=SimpleNamespace(event_queue=queue.Queue()))  # type: ignore[arg-type]
    rec = view2.task_history[skey]["build"]
    assert rec["id"] == "#01"
    assert rec["status"] == "done"
    assert [a["status"] for a in rec["attempts"]] == ["pending", "failed", "done"]
    assert [a["attempt"] for a in rec["attempts"]] == [1, 2, 3]
    assert rec["attempts"][1]["failure_kind"] == "execution_failed"
    assert rec["attempts"][2]["replaced"] is True

    ctx = SimpleNamespace(cwd=tmp_path, chat_id="c1", view=view2)
    _cmd_tasks("/tasks #01", ctx)
    out = capsys.readouterr().out
    assert "#01 build" in out
    assert "execution_failed" in out
    assert "[replaced]" in out
