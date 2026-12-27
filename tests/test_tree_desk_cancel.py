"""The Web Desk's pause/cancel vs a run started in a terminal.

POST /api/rat-core/trees/:id/cancel (server/ratCoreTreeRoutes.ts) used to write the new status straight into the tree
file. A run in another process (`rat tree` in a terminal) keeps its own copy in memory and saves it on every event, so
it went on running and its next save put the status back. The route now asks the run to stop through a stop file
(rat.tree.request_stop) that the run polls, and edits the tree only once it holds the run lock.

The route tests run the route's own script, cut out of the TypeScript source, as the server does.
"""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path

import pytest

from rat import tree as T
from rat.tree import CallResult, CheckOutcome, Hooks, TreeRun, new_tree
from tests.test_tree_desk_answer_race import route_script, run_route

pytestmark = pytest.mark.skipif(T.fcntl is None, reason="needs flock")

CANCEL = ("server/ratCoreTreeRoutes.ts", "app.post('/api/rat-core/trees/:id/cancel'")


class LiveRun:
    """A TreeRun in a thread whose agent call blocks until it is cancelled (or `release` is set)."""

    def __init__(self, state: Path, workdir: Path, *, honour_cancel: bool = True) -> None:
        self.cancel = threading.Event()
        self.in_call = threading.Event()
        self.release = threading.Event()
        self.honour_cancel = honour_cancel
        hooks = Hooks(call=self._call, check=lambda *a: CheckOutcome(True, 0, ""))
        self.tree = new_tree("ship it", workdir)
        self.run = TreeRun(self.tree, hooks, state, cancel_event=self.cancel)
        self.result: T.Tree | None = None
        self.thread = threading.Thread(target=self._go, daemon=True)

    def _call(self, prompt, role, mode, meta) -> CallResult:
        self.in_call.set()
        while not self.release.is_set():
            if self.honour_cancel and self.cancel.is_set():
                return CallResult(text="", ok=False, cancelled=True)
            time.sleep(0.02)
        return CallResult(text="", ok=False, error="released")

    def _go(self) -> None:
        self.result = self.run.run()

    def start(self) -> LiveRun:
        self.thread.start()
        assert self.in_call.wait(10), "the run never reached its agent call"
        return self

    def join(self) -> None:
        self.release.set()
        self.thread.join(20)
        assert not self.thread.is_alive(), "the run did not end"


def on_disk(state: Path, tree_id: str) -> dict:
    return json.loads(T.tree_file(state, tree_id).read_text())


@pytest.mark.parametrize("mode", ["cancelled", "paused"])
def test_a_desk_stop_during_a_terminal_run_stops_it_and_is_not_undone(tmp_path, mode):
    state = tmp_path / "state"
    live = LiveRun(state, tmp_path).start()
    try:
        out = run_route(route_script(*CANCEL), state, {"id": live.tree.id, "targetStatus": mode})
        assert out.returncode == 0, out.stderr
        data = json.loads(out.stdout)
        assert data["ok"] and not data.get("pending"), data
        assert data["tree"]["status"] == mode, data["tree"]["status"]
        live.thread.join(10)
        assert not live.thread.is_alive(), "the Desk's request did not stop the run"
    finally:
        live.join()
    assert live.result is not None and live.result.status == mode
    assert on_disk(state, live.tree.id)["status"] == mode, "the run's last save undid the Desk's status"
    ends = [ev for ev in T.read_events(state, live.tree.id) if ev["kind"] == "tree_end"]
    assert len(ends) == 1 and ends[0]["tree_status"] == mode, ends
    assert not T.stop_file(state, live.tree.id).exists(), "the stop request outlived the run"
    seqs = [ev["seq"] for ev in T.read_events(state, live.tree.id)]
    assert len(seqs) == len(set(seqs)), seqs


def test_a_run_that_cannot_stop_yet_takes_the_request_later(tmp_path):
    state = tmp_path / "state"
    live = LiveRun(state, tmp_path, honour_cancel=False).start()
    try:
        out = run_route(route_script(*CANCEL), state,
                        {"id": live.tree.id, "targetStatus": "cancelled", "waitSeconds": 0.5})
        data = json.loads(out.stdout)
        assert data["ok"] and data.get("pending"), data
        assert live.thread.is_alive()
    finally:
        live.join()  # the agent call returns; the run sees the request on its way out
    assert on_disk(state, live.tree.id)["status"] == "cancelled"
    assert not T.stop_file(state, live.tree.id).exists()


def test_a_leftover_stop_request_does_not_stop_the_next_run(tmp_path):
    state = tmp_path / "state"
    t = new_tree("ship it", tmp_path)
    T.trees_dir(state).mkdir(parents=True)
    T.request_stop(state, t.id, "cancelled", "from a run that died")
    time.sleep(0.05)  # older than the next run
    live = LiveRun(state, tmp_path)
    live.tree.id = t.id
    live.start()
    time.sleep(T.STOP_POLL * 3)
    assert live.thread.is_alive(), "a stop request left by an earlier run stopped this one"
    assert not T.stop_file(state, t.id).exists(), "the leftover request was not removed"
    live.cancel.set()
    live.join()


def test_cancel_with_no_live_run_writes_the_status_and_leaves_no_request(tmp_path):
    state = tmp_path / "state"
    t = new_tree("ship it", tmp_path)
    t.status = "failed"
    T.trees_dir(state).mkdir(parents=True)
    T.atomic_write_json(T.tree_file(state, t.id), t.to_dict())
    out = run_route(route_script(*CANCEL), state, {"id": t.id, "targetStatus": "cancelled"})
    data = json.loads(out.stdout)
    assert data["ok"] and not data.get("pending")
    assert on_disk(state, t.id)["status"] == "cancelled"
    assert not T.stop_file(state, t.id).exists()


def test_a_finished_tree_is_not_relabelled(tmp_path):
    state = tmp_path / "state"
    t = new_tree("ship it", tmp_path)
    t.status, t.phase = "done", "end"
    T.trees_dir(state).mkdir(parents=True)
    T.atomic_write_json(T.tree_file(state, t.id), t.to_dict())
    out = run_route(route_script(*CANCEL), state, {"id": t.id, "targetStatus": "cancelled"})
    data = json.loads(out.stdout)
    assert data["ok"] and data["tree"]["status"] == "done"
    assert on_disk(state, t.id)["status"] == "done"
