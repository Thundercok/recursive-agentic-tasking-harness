"""The Web Desk's /tree write routes vs a run that is still going.

POST /api/rat-core/trees/:id/answer (server/ratDiagnosticsChatCliRoutes.ts) runs an inline Python script that loads the
tree, edits it and writes it back, without the tree's running lock. A run that holds the lock (a `rat tree` in a
terminal, or the Desk's own background resume) keeps its own copy in memory and saves it on every event, so the
Desk's edit is undone and the two writers hand out the same event `seq`.

These tests run the route's own script, cut out of the TypeScript source, as the server does (python -c, payload on
stdin), so they test the shipped code, not a copy of it.
"""
from __future__ import annotations

import ast
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from rat import tree as T
from rat.tree import CallResult, CheckOutcome, Hooks, TreeRun, new_tree

ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.skipif(T.fcntl is None, reason="needs flock")


def route_script(ts_file: str, route: str, var: str = "script") -> str:
    """The Python lines of `const <var> = [ ... ].join('\\n')` that follow `route` in `ts_file`."""
    src = (ROOT / ts_file).read_text(encoding="utf-8")
    start = src.index(f"const {var} = [", src.index(route))
    end = src.index("].join('\\n')", start)
    lines = []
    for raw in src[start + len(f"const {var} = ["):end].splitlines():
        s = raw.strip()
        if not s or s.startswith("//"):
            continue
        lines.append(ast.literal_eval(s.rstrip(",")))
    return "\n".join(lines)


ANSWER = "chat_cli.post_rat_core_trees_by_id_answer"  # rat/desk/chat_cli.py


def run_route(script: str, state: Path, payload: dict) -> subprocess.CompletedProcess:
    """Run a route in its own process, as the server does: these tests are about two processes at once (the run's
    lock, two answers together), so the route must not share this one. `script` is a rat.desk route
    ("<module>.<function>", run as `python -m rat.desk`) or a script cut out of the TypeScript."""
    env = dict(os.environ, RAT_STATE_DIR=str(state), PYTHONPATH=str(ROOT), PYTHONIOENCODING="utf-8")
    argv = ["-m", "rat.desk", script] if re.fullmatch(r"\w+\.\w+", script) else ["-c", script]
    return subprocess.run([sys.executable, *argv], input=json.dumps(payload), capture_output=True, text=True,
                          env=env, cwd=str(ROOT), timeout=60)


def waiting_run(state: Path, workdir: Path) -> TreeRun:
    """A run paused at a question, the way TreeRun._ask leaves it while hooks.ask blocks."""
    t = new_tree("ship it", workdir)
    hooks = Hooks(call=lambda *a: CallResult(text="", ok=True), check=lambda *a: CheckOutcome(True, 0, ""))
    run = TreeRun(t, hooks, state)
    run.emit("tree_start")
    t.root.status, t.status = "needs_you", "needs_you"
    run.emit("needs_you", t.root, "Double the cap and go on?", ask="budget")
    return run


def test_answer_route_refuses_while_the_run_holds_its_lock(tmp_path):
    state = tmp_path / "state"
    run = waiting_run(state, tmp_path)
    with T.running_lock(state, run.tree.id):  # the live run's lock, as TreeRun.run() holds it
        out = run_route(ANSWER, state, {"id": run.tree.id, "nodeId": "", "answer": "yes"})
    assert out.returncode == 0, out.stderr
    data = json.loads(out.stdout)
    assert data.get("ok") is False and data.get("busy"), (
        f"the route edited a tree another process is running: {out.stdout[:300]}")


def test_an_answer_from_the_desk_is_not_undone_by_the_runs_next_save(tmp_path):
    state = tmp_path / "state"
    run = waiting_run(state, tmp_path)
    with T.running_lock(state, run.tree.id):  # the run is alive (TreeRun.run holds this for its whole life)
        out = run_route(ANSWER, state, {"id": run.tree.id, "nodeId": "root", "answer": "yes"})
        data = json.loads(out.stdout)
        run.emit("budget_raised", run.tree.root, "cap now $4.00")  # the run writes its next event
    on_disk = json.loads(T.tree_file(state, run.tree.id).read_text())
    if data["ok"]:  # the Desk told the user the answer was taken: it must still be there
        assert on_disk["root"]["status"] != "needs_you", "the Desk's answer was overwritten by the run's stale copy"
    else:
        assert data.get("busy"), data


def test_desk_and_run_never_give_out_the_same_event_seq(tmp_path):
    state = tmp_path / "state"
    run = waiting_run(state, tmp_path)
    with T.running_lock(state, run.tree.id):
        run_route(ANSWER, state, {"id": run.tree.id, "nodeId": "root", "answer": "yes"})
        run.emit("budget_raised", run.tree.root, "cap now $4.00")
    seqs = [ev["seq"] for ev in T.read_events(state, run.tree.id)]
    assert len(seqs) == len(set(seqs)), f"two writers gave out the same event seq: {seqs}"


def test_two_desk_answers_at_once_both_succeed(tmp_path):
    """Every route script writes `<id>.json.tmp`: two at once share it, and the later os.replace finds it gone."""
    state = tmp_path / "state"
    run = waiting_run(state, tmp_path)
    script = ANSWER
    failures = []
    for _ in range(15):
        with ThreadPoolExecutor(max_workers=6) as pool:
            outs = list(pool.map(lambda _i: run_route(script, state, {"id": run.tree.id, "answer": "ok"}), range(6)))
        failures += [o.stderr.strip().splitlines()[-1] for o in outs if o.returncode != 0]
    assert not failures, f"{len(failures)} of 90 answer requests crashed; first: {failures[0]}"


NODE_PATCH = ("server/ratCoreTreeRoutes.ts", "app.patch('/api/rat-core/trees/:id/nodes/:nodeId'")


def test_a_step_edit_from_the_desk_is_refused_while_a_terminal_run_holds_the_lock(tmp_path):
    """The PATCH route checked only runs the server itself started; a `rat tree` in a terminal undid the edit."""
    state = tmp_path / "state"
    run = waiting_run(state, tmp_path)
    payload = {"id": run.tree.id, "nodeId": "root", "patch": {"goal": "a new goal"}, "shouldResume": False}
    with T.running_lock(state, run.tree.id):
        out = run_route(route_script(*NODE_PATCH), state, payload)
        data = json.loads(out.stdout)
        run.emit("budget_raised", run.tree.root, "cap now $4.00")
    if data["ok"]:
        on_disk = json.loads(T.tree_file(state, run.tree.id).read_text())
        assert on_disk["root"]["goal"] == "a new goal", "the run's next save undid the Desk's edit"
    assert data.get("busy"), data
    out = run_route(route_script(*NODE_PATCH), state, payload)  # once the run is over, the edit goes through
    assert json.loads(out.stdout)["ok"], out.stdout
    assert json.loads(T.tree_file(state, run.tree.id).read_text())["root"]["goal"] == "a new goal"
