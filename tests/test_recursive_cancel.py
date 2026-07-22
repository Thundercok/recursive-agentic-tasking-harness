import json
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

from rat.adapters.base import start_cancel_watcher
from rat.recursive import Limits, RecursiveSolver, engine_callbacks


def test_preset_cancel_event_skips_without_calling_decide_or_run():
    cancel = threading.Event()
    cancel.set()
    called = []

    def decide(_p):
        called.append("decide")
        return '{"action": "do"}'

    def run(_g, _c):
        called.append("run")
        return True, "ok"

    root = RecursiveSolver(decide, run, cancel_event=cancel).solve("root")
    assert called == []
    assert root.status == "skipped"
    assert root.result == "cancelled"


def test_cancel_during_child_stops_siblings_and_skips_replan():
    cancel = threading.Event()
    ran = []
    replanned = []

    def decide(prompt):
        if "failed" in prompt:
            replanned.append(prompt)
            return json.dumps({"action": "split", "subtasks": ["retry"]})
        if "Task: root" in prompt:
            return json.dumps({"action": "split", "subtasks": ["a", "b", "c"]})
        return json.dumps({"action": "do"})

    def run(goal, _ctx):
        ran.append(goal)
        if goal == "a":
            cancel.set()
            return False, "interrupted"
        return True, "ok"

    root = RecursiveSolver(decide, run, Limits(max_replans=2), cancel_event=cancel).solve("root")
    assert ran == ["a"]
    assert replanned == []
    assert root.status == "skipped"
    assert root.result == "cancelled"
    assert [(c.goal, c.status, c.result) for c in root.children] == [
        ("a", "skipped", "cancelled"),
        ("b", "skipped", "skipped: cancelled"),
        ("c", "skipped", "skipped: cancelled"),
    ]


def test_cancel_after_completed_child_prevents_next_child():
    cancel = threading.Event()
    ran = []

    def decide(prompt):
        if "Task: root" in prompt:
            return json.dumps({"action": "split", "subtasks": ["first", "second", "third"]})
        return json.dumps({"action": "do"})

    def run(goal, _ctx):
        ran.append(goal)
        if goal == "first":
            cancel.set()
        return True, f"did {goal}"

    root = RecursiveSolver(decide, run, cancel_event=cancel).solve("root")
    assert ran == ["first"]
    assert root.status == "skipped"
    assert root.result == "cancelled"
    assert [(c.goal, c.status, c.result) for c in root.children] == [
        ("first", "done", "did first"),
        ("second", "skipped", "skipped: cancelled"),
        ("third", "skipped", "skipped: cancelled"),
    ]


def test_cancel_during_plan_skips_execution():
    cancel = threading.Event()
    ran = []

    def decide(_prompt):
        cancel.set()
        return json.dumps({"action": "split", "subtasks": ["a", "b"]})

    def run(goal, _ctx):
        ran.append(goal)
        return True, "ok"

    root = RecursiveSolver(decide, run, cancel_event=cancel).solve("root")
    assert ran == []
    assert root.status == "skipped"
    assert root.result == "cancelled"


def test_engine_callbacks_forwards_cancel_event_and_skips_when_set(tmp_path: Path, monkeypatch):
    cancel = threading.Event()
    calls = []
    verify_calls = []

    class _FakeEngine:
        store = object()
        cfg = SimpleNamespace(default_timeout=30.0)

        def choose_agent(self, prompt=""):
            return SimpleNamespace(agent="claude")

        def execute_once(self, lane, prompt, workdir, **kw):
            calls.append((lane, kw.get("mode"), kw.get("cancel_event")))
            if kw.get("mode") == "build":
                cancel.set()
            return SimpleNamespace(
                result=SimpleNamespace(
                    exit_code=130 if kw.get("mode") == "build" else 0,
                    cancelled=kw.get("mode") == "build",
                    total_tokens=10,
                    tokens=10,
                    unmetered_calls=0,
                ),
                check=None,
                verdict=SimpleNamespace(status="ok", summary="", unsupported_claims=()),
                response_text='{"action": "do"}' if kw.get("mode") == "plan" else "",
            )

    def _fake_verify(store, workdir, out, lane, mode, snapshot_before=None, cancelled=False, timeout=300.0):
        verify_calls.append(cancelled)
        return out

    monkeypatch.setattr("rat.recursive.verify_outcome", _fake_verify)

    decide, run = engine_callbacks(_FakeEngine(), tmp_path, planner="claude", builder="claude", cancel_event=cancel)
    assert decide("plan me") == '{"action": "do"}'
    res = run("do work", "")
    assert res == (False, "cancelled")
    assert res.failure_kind == ""
    assert calls == [
        ("claude", "plan", cancel),
        ("claude", "build", cancel),
    ]
    assert verify_calls == [True]

    # Once cancelled, neither decide nor run calls execute_once again.
    assert decide("again") == ""
    assert run("again", "") == (False, "cancelled")
    assert len(calls) == 2


def test_cancel_event_kills_running_leaf_process_group():
    cancel = threading.Event()
    started = threading.Event()
    holder = {}

    def decide(prompt):
        if "Task: root" in prompt:
            return json.dumps({"action": "split", "subtasks": ["long", "never"]})
        return json.dumps({"action": "do"})

    def run(goal, _ctx):
        if goal == "never":
            holder["never_ran"] = True
            return True, "should not run"
        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            start_new_session=True,
        )
        stop_watch = start_cancel_watcher(proc, cancel)
        holder["proc"] = proc
        started.set()
        try:
            proc.wait(timeout=5)
        finally:
            stop_watch.set()
        return proc.returncode == 0, f"rc={proc.returncode}"

    timer = threading.Timer(0.15, cancel.set)
    timer.start()
    try:
        t0 = time.monotonic()
        root = RecursiveSolver(decide, run, cancel_event=cancel).solve("root")
        elapsed = time.monotonic() - t0
    finally:
        timer.cancel()

    assert started.is_set()
    assert elapsed < 3.0
    assert holder["proc"].poll() is not None
    assert "never_ran" not in holder
    assert root.status == "skipped"
    assert root.result == "cancelled"
    assert [c.status for c in root.children] == ["skipped", "skipped"]


def test_cancel_during_replan_marks_parent_and_siblings_cancelled():
    cancel = threading.Event()
    ran = []

    def decide(prompt):
        if "Failed sub-task:" in prompt:
            cancel.set()
            return json.dumps({"action": "split", "subtasks": ["retry"]})
        if "Task: root" in prompt:
            return json.dumps({"action": "split", "subtasks": ["first", "second"]})
        return json.dumps({"action": "do"})

    def run(goal, _ctx):
        ran.append(goal)
        return False, "boom"

    root = RecursiveSolver(decide, run, cancel_event=cancel).solve("root")
    assert ran == ["first"]
    assert root.status == "skipped"
    assert root.result == "cancelled"
    assert [c.status for c in root.children] == ["failed", "skipped"]
    assert root.children[0].replaced is False
    assert root.children[1].result == "skipped: cancelled"


def test_cmd_tree_forwards_cancel_event(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from rat.commands.cmd_session import _cmd_tree

    seen = {}

    def _fake_callbacks(engine, cwd, cancel_event=None):
        seen["cb_cancel"] = cancel_event
        return (lambda _p: '{"action": "do"}', lambda _g, _c: (True, "ok"))

    class _FakeSolver:
        def __init__(self, decide, run, on_event=None, workdir=None, cancel_event=None):
            seen["solver_cancel"] = cancel_event
            self.limits = SimpleNamespace(max_replans=2)

        def solve(self, task):
            from rat.recursive import TaskNode
            return TaskNode(goal=task, status="done", result="ok")

    monkeypatch.setattr("rat.recursive.engine_callbacks", _fake_callbacks)
    monkeypatch.setattr("rat.recursive.RecursiveSolver", _FakeSolver)

    ctx = SimpleNamespace(engine=object(), cwd=tmp_path)
    _cmd_tree("/tree demo", ctx)
    assert isinstance(seen["cb_cancel"], threading.Event)
    assert seen["cb_cancel"] is seen["solver_cancel"]
