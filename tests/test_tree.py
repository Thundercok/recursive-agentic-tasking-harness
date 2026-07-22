"""The /tree core: direct first, one schema-checked plan, leaves, root check, budget, handoffs, resume."""
from __future__ import annotations

import json
import queue
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat import tree as T
from rat.tree import CallResult, CheckOutcome, Hooks, TreeBudget, TreeRun, new_tree, parse_plan


def plan(*leaves, why="split it") -> str:
    return json.dumps({"why": why, "leaves": list(leaves)})


def leaf(i, goal=None, deps=(), check="", files=(), children=None):
    d = {"id": i, "goal": goal or f"do {i}", "depends_on": list(deps), "check": check, "files": list(files)}
    if children:
        d["children"] = children
    return d


class Fake:
    """Scripted model calls and checks. `planner` answers are popped in order; `leaf_ok(node_id, attempt)` says
    whether a build call finishes; `checks[cmd]` is a list of pass/fail results popped in order (last one repeats)."""

    def __init__(self, planner=(), leaf_ok=None, checks=None, cost=0.01, tokens=1000):
        self.planner = list(planner)
        self.leaf_ok = leaf_ok or (lambda node, n: True)
        self.checks = {k: list(v) for k, v in (checks or {}).items()}
        self.cost, self.tokens = cost, tokens
        self.calls: list[tuple[str, str, str]] = []  # (role, node_id, prompt)
        self.check_runs: list[str] = []
        self.attempts: dict[str, int] = {}

    def call(self, prompt, role, mode, meta):
        self.calls.append((role, meta["node_id"], prompt))
        if role == "planner":
            assert mode == "plan"
            return CallResult(text=self.planner.pop(0), ok=True, cost_usd=self.cost, tokens=self.tokens)
        assert mode == "build"
        n = self.attempts[meta["node_id"]] = self.attempts.get(meta["node_id"], 0) + 1
        ok = self.leaf_ok(meta["node_id"], n)
        return CallResult(text=f"worked on {meta['node_id']}", ok=ok, cost_usd=self.cost, tokens=self.tokens,
                          error="" if ok else f"Error: {meta['node_id']} broke on attempt {n}")

    def check(self, cmd):
        self.check_runs.append(cmd)
        seq = self.checks.get(cmd, [True])
        passed = seq.pop(0) if len(seq) > 1 else seq[0]
        return CheckOutcome(passed=passed, exit_code=0 if passed else 1,
                            output="" if passed else f"collected 3 items\nFAILED tests/x.py::t - AssertionError: {cmd}")

    def hooks(self):
        return Hooks(call=self.call, check=self.check)

    def roles(self):
        return [r for r, _, _ in self.calls]


def run(fake, tmp_path, goal="fix the bug", root_check="pytest -q", split=False, **kw):
    t = new_tree(goal, tmp_path, root_check, force_split=split, **kw)
    events: list[dict] = []
    TreeRun(t, fake.hooks(), tmp_path / "state", on_event=events.append, cancel_event=kw.get("cancel")).run()
    return t, events


# ── gate 2 ──────────────────────────────────────────────────────────────────

def test_forced_five_leaf_split_makes_at_most_six_calls(tmp_path):
    fake = Fake(planner=[plan(*(leaf(f"s{i}") for i in range(1, 6)))])
    t, _ = run(fake, tmp_path, split=True)
    assert t.status == "done", t.reason
    assert len(fake.calls) <= 6
    assert fake.roles() == ["planner"] + ["leaf"] * 5
    assert [n.status for n in t.leaves()] == ["done"] * 5
    assert fake.check_runs == ["pytest -q"]  # the root check, once, at the end
    assert t.root.status == "skipped"


# ── direct first ─────────────────────────────────────────────────────────────

def test_direct_attempt_that_passes_the_check_is_the_whole_tree(tmp_path):
    fake = Fake()
    t, _ = run(fake, tmp_path)
    assert (t.status, fake.roles(), fake.check_runs) == ("done", ["leaf"], ["pytest -q"])
    assert t.nodes == []


def test_without_a_check_command_the_result_is_unverified_not_passed(tmp_path):
    fake = Fake()
    t, _ = run(fake, tmp_path, root_check="")
    assert t.status == "unverified"
    assert "unverified" in t.reason
    assert fake.roles() == ["leaf"] and fake.check_runs == []


def test_failed_direct_attempt_plans_once_runs_leaves_and_checks_the_root(tmp_path):
    fake = Fake(planner=[plan(leaf("a"), leaf("b", deps=["a"]))], checks={"pytest -q": [False, True]})
    t, _ = run(fake, tmp_path)
    assert t.status == "done", t.reason
    assert fake.roles() == ["leaf", "planner", "leaf", "leaf"]
    assert fake.check_runs == ["pytest -q", "pytest -q"]
    plan_prompt = fake.calls[1][2]
    assert "FAILED tests/x.py::t" in plan_prompt  # the direct attempt's exact error lines reach the planner
    assert '"leaves"' in plan_prompt  # and the schema


def test_root_check_failing_after_the_leaves_fails_the_tree(tmp_path):
    fake = Fake(planner=[plan(leaf("a"), leaf("b"))], checks={"pytest -q": [False]})
    t, _ = run(fake, tmp_path)
    assert t.status == "failed"
    assert "root check failed" in t.reason
    assert all(n.status == "done" for n in t.leaves())


# ── plan once, schema, repair ────────────────────────────────────────────────

def test_invalid_plan_gets_one_repair_call(tmp_path):
    fake = Fake(planner=['{"leaves": [{"goal": "no id"}]}', plan(leaf("a"), leaf("b"))])
    t, events = run(fake, tmp_path, split=True)
    assert t.status == "done"
    assert fake.roles() == ["planner", "planner", "leaf", "leaf"]
    assert "does not match the schema" in fake.calls[1][2] and "'id' is a required property" in fake.calls[1][2]
    assert [e["kind"] for e in events].count("plan_invalid") == 1


def test_plan_still_invalid_after_the_repair_fails_without_running_anything(tmp_path):
    fake = Fake(planner=["not json", '{"nope": 1}'])
    t, _ = run(fake, tmp_path, split=True)
    assert t.status == "failed"
    assert fake.roles() == ["planner", "planner"]
    assert "after one repair" in t.reason


@pytest.mark.parametrize("bad, expect", [
    (plan(leaf("a", children=[leaf("b", children=[leaf("c")])])), "max depth 2"),
    (plan(leaf("a", deps=["b"]), leaf("b", deps=["a"])), "cycle"),
    (plan(leaf("a", deps=["zzz"])), "unknown id"),
    (plan(leaf("a"), leaf("a")), "used twice"),
    (plan(*(leaf(f"x{i}") for i in range(9))), "9 items: at most 8"),
    (plan(leaf("a", children=[leaf(f"c{i}") for i in range(5)]), leaf("b", children=[leaf(f"d{i}") for i in range(4)])),
     "at most 8"),
])
def test_plan_validation_rejects(bad, expect):
    nodes, _, errors = parse_plan(bad)
    assert nodes is None
    assert any(expect in e for e in errors), errors


def test_children_inherit_their_groups_dependencies_and_a_group_is_done_with_its_children(tmp_path):
    p = plan(leaf("a"), leaf("g", deps=["a"], children=[leaf("g1"), leaf("g2", deps=["g1"])]), leaf("z", deps=["g"]))
    fake = Fake(planner=[p])
    t, _ = run(fake, tmp_path, split=True)
    assert t.status == "done"
    assert [nid for r, nid, _ in fake.calls if r == "leaf"] == ["a", "g1", "g2", "z"]
    g = next(n for n in t.nodes if n.id == "g")
    assert g.group and g.status == "done"
    assert {n.id: n.depth for n in t.nodes} == {"a": 1, "g": 1, "g1": 2, "g2": 2, "z": 1}


# ── leaves fail: replan only that leaf ───────────────────────────────────────

def test_failed_leaf_is_replanned_alone_and_its_sibling_is_kept(tmp_path):
    """A fails, B succeeds, C needs B: B is kept, A alone is replanned and rerun, C runs."""
    replacement = json.dumps({"id": "A", "goal": "do A another way", "check": "pytest -q tests/a.py"})
    fake = Fake(planner=[plan(leaf("A", check="pytest -q tests/a.py"), leaf("B"), leaf("C", deps=["B"])), replacement],
                leaf_ok=lambda nid, n: not (nid == "A" and n == 1))
    t, _ = run(fake, tmp_path, split=True)
    assert t.status == "done", t.reason
    assert [nid for r, nid, _ in fake.calls] == ["root", "A", "A", "A", "B", "C"]
    assert fake.roles() == ["planner", "leaf", "planner", "leaf", "leaf", "leaf"]
    assert fake.attempts == {"A": 2, "B": 1, "C": 1}
    a = t.nodes[0]
    assert (a.goal, a.replans, a.status) == ("do A another way", 1, "done")
    replan_prompt = fake.calls[2][2]
    assert "Error: A broke on attempt 1" in replan_prompt


def test_leaf_that_still_fails_skips_its_dependents_but_not_independent_leaves(tmp_path):
    fake = Fake(planner=[plan(leaf("A"), leaf("B", deps=["A"]), leaf("C")), '{"give_up": true}'],
                leaf_ok=lambda nid, n: nid != "A")
    t, _ = run(fake, tmp_path, split=True)
    assert t.status == "failed"
    assert {n.id: n.status for n in t.nodes} == {"A": "failed", "B": "skipped", "C": "done"}
    assert fake.check_runs == []  # the root check is not run on an unfinished tree
    assert "A" in t.reason


def test_leaf_check_decides_whether_a_leaf_passed(tmp_path):
    fake = Fake(planner=[plan(leaf("A", check="pytest tests/a.py")), '{"give_up": true}'],
                checks={"pytest tests/a.py": [False]})
    t, _ = run(fake, tmp_path, split=True)
    assert t.nodes[0].status == "failed"
    assert t.nodes[0].error_lines == ["FAILED tests/x.py::t - AssertionError: pytest tests/a.py"]


# ── small handoffs ───────────────────────────────────────────────────────────

def test_leaf_gets_goal_files_dependency_diff_summary_and_error_lines_but_no_transcript(tmp_path):
    diffs = iter(["diff --git a/src/x.py b/src/x.py\n--- a/src/x.py\n+++ b/src/x.py\n+new\n+line\n-old\n", ""])
    snaps = iter(range(100))
    fake = Fake(planner=[plan(leaf("A", files=["src/x.py"]), leaf("B", deps=["A"], files=["src/y.py"]))])
    hooks = Hooks(call=fake.call, check=fake.check, snapshot=lambda: f"s{next(snaps)}", diff=lambda a, b: next(diffs))
    t = new_tree("the big goal", tmp_path, "pytest -q", force_split=True)
    TreeRun(t, hooks, tmp_path / "state").run()
    b_prompt = fake.calls[2][2]
    assert "Your step: do B" in b_prompt
    assert "Files for this step: src/y.py" in b_prompt
    assert "- A: do A -> changed src/x.py +2 -1" in b_prompt
    assert "worked on A" not in b_prompt  # A's reply (its transcript) is never handed on
    assert t.nodes[0].changed_files == ["src/x.py"]


def test_error_lines_pick_the_failure_not_the_noise():
    out = "platform darwin\ncollected 9 items\n\n...F.....\nE   assert 1 == 2\nFAILED t.py::x - assert 1 == 2\n9 run"
    assert T.error_lines(out) == ["E   assert 1 == 2", "FAILED t.py::x - assert 1 == 2"]
    assert T.error_lines("just\nsome\nlines") == ["just", "some", "lines"]


# ── budget ───────────────────────────────────────────────────────────────────

def test_budget_stops_before_the_next_call_and_warns_at_70_and_85(tmp_path):
    fake = Fake(planner=[plan(*(leaf(f"s{i}") for i in range(1, 6)))], cost=0.25)
    t, events = run(fake, tmp_path, split=True, max_usd=1.0)
    assert t.status == "stopped"
    assert "dollar cap" in t.reason
    assert len(fake.calls) == 4  # $0.25 each: the 5th call would start at the $1.00 cap
    warns = [e["detail"] for e in events if e["kind"] == "budget_warning"]
    assert len(warns) == 2 and warns[0].startswith("70%") and warns[1].startswith("85%")


def test_unknown_usage_is_never_free():
    b = TreeBudget(max_usd=1.0, max_tokens=1_000_000)
    b.charge(None, None)
    assert b.spent_usd == T.UNPRICED_CALL_USD and b.spent_tokens == T.UNMETERED_CALL_TOKENS
    assert (b.unpriced_calls, b.unmetered_calls) == (1, 1)
    b.charge(None, 10)
    assert b.stop_reason() is not None


def test_token_cap_stops_too():
    b = TreeBudget(max_usd=100.0, max_tokens=5000)
    b.charge(0.0, 5000)
    assert "token cap" in b.stop_reason()


def test_budget_charging_is_thread_safe():
    b = TreeBudget(max_usd=1e9, max_tokens=10**12)

    def work():
        for _ in range(2000):
            b.charge(0.001, 3)

    threads = [threading.Thread(target=work) for _ in range(8)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert b.calls == 16000 and b.spent_tokens == 48000
    assert round(b.spent_usd, 3) == 16.0


# ── resume, cancel, events ───────────────────────────────────────────────────

def test_resume_after_a_crash_does_not_rerun_finished_leaves(tmp_path):
    fake = Fake(planner=[plan(leaf("a"), leaf("b"), leaf("c"))])
    real_call = fake.call

    def crashing(prompt, role, mode, meta):
        if meta["node_id"] == "c":
            raise KeyboardInterrupt("power cut")
        return real_call(prompt, role, mode, meta)

    t = new_tree("goal", tmp_path, "pytest -q", force_split=True)
    with pytest.raises(KeyboardInterrupt):
        TreeRun(t, Hooks(call=crashing, check=fake.check), tmp_path / "state").run()
    saved = T.load_tree(tmp_path / "state", t.id)
    assert {n.id: n.status for n in saved.nodes} == {"a": "done", "b": "done", "c": "running"}

    fake2 = Fake()
    t2 = TreeRun(saved, fake2.hooks(), tmp_path / "state").run()
    assert t2.status == "done"
    assert [nid for _, nid, _ in fake2.calls] == ["c"]
    assert t2.budget.calls == 3 + 1  # the plan, a, b before the crash; c after


def test_cancel_stops_the_tree_and_resume_finishes_it(tmp_path):
    cancel = threading.Event()
    fake = Fake(planner=[plan(leaf("a"), leaf("b"))])
    real_call = fake.call

    def call(prompt, role, mode, meta):
        res = real_call(prompt, role, mode, meta)
        if meta["node_id"] == "a":
            cancel.set()
        return res

    t = new_tree("goal", tmp_path, "pytest -q", force_split=True)
    TreeRun(t, Hooks(call=call, check=fake.check), tmp_path / "state", cancel_event=cancel).run()
    assert t.status == "cancelled"
    assert t.nodes[0].status == "waiting"  # its work is redone on resume
    t2 = TreeRun(T.load_tree(tmp_path / "state", t.id), Fake().hooks(), tmp_path / "state").run()
    assert t2.status == "done"


def test_every_change_is_saved_and_logged_in_order(tmp_path):
    fake = Fake(planner=[plan(leaf("a"), leaf("b"))], checks={"pytest -q": [False, True]})
    t, events = run(fake, tmp_path)
    logged = T.read_events(tmp_path / "state", t.id)
    assert logged == events
    assert [e["seq"] for e in logged] == list(range(1, len(logged) + 1))
    assert logged[0]["kind"] == "tree_start" and logged[-1]["kind"] == "tree_end"
    assert json.loads(T.tree_file(tmp_path / "state", t.id).read_text())["status"] == "done"


def test_resuming_a_failed_tree_retries_only_what_did_not_finish(tmp_path):
    fake = Fake(planner=[plan(leaf("a"), leaf("b")), '{"give_up": true}'], leaf_ok=lambda nid, n: nid != "b")
    t, _ = run(fake, tmp_path, split=True)
    assert t.status == "failed"
    fake2 = Fake()
    t2 = TreeRun(T.load_tree(tmp_path / "state", t.id), fake2.hooks(), tmp_path / "state").run()
    assert t2.status == "done"
    assert [nid for _, nid, _ in fake2.calls] == ["b"]


def test_tree_calls_carry_tree_node_parent_and_role(tmp_path):
    seen: list[dict] = []
    fake = Fake(planner=[plan(leaf("g", children=[leaf("g1")]))])
    real_call = fake.call

    def call(prompt, role, mode, meta):
        seen.append(dict(meta, scope=T.call_scope()))
        return real_call(prompt, role, mode, meta)

    t = new_tree("goal", tmp_path, "", force_split=True)
    TreeRun(t, Hooks(call=call, check=fake.check), tmp_path / "state").run()
    assert [(m["node_id"], m["parent_id"], m["role"]) for m in seen] == [("root", "", "planner"), ("g1", "g", "leaf")]
    assert all(m["tree_id"] == t.id and m["scope"]["tree_id"] == t.id for m in seen)
    assert T.call_scope() == {}


# ── wiring ───────────────────────────────────────────────────────────────────

class _Engine:
    def __init__(self, tmp_path, exit_code=0, cost=0.02):
        self.cfg = SimpleNamespace(state_dir=tmp_path / "state", default_timeout=30.0)
        self.store = SimpleNamespace(get_check_cmd=lambda wd: "")
        self.exit_code, self.cost = exit_code, cost
        self.seen: list[tuple] = []

    def choose_agent(self, prompt="", runtimes=None):
        return SimpleNamespace(agent="claude")

    def execute_once(self, agent, prompt, workdir, **kw):
        self.seen.append((agent, kw["mode"], kw["call_meta"], kw["use_worktree"]))
        r = SimpleNamespace(exit_code=self.exit_code, cost_usd=self.cost, total_tokens=1234, tokens=1, diff="",
                            stderr="boom", cancelled=False)
        return SimpleNamespace(result=r, response_text="done")


def test_run_tree_wires_the_engine_and_has_no_check_so_reports_unverified(tmp_path):
    eng = _Engine(tmp_path)
    t = T.run_tree(eng, tmp_path, "fix it", planner="claude", builder="claude")
    assert t.status == "unverified"
    agent, mode, meta, use_wt = eng.seen[0]
    assert (agent, mode, use_wt, meta["role"], meta["node_id"]) == ("claude", "build", False, "leaf", "root")
    assert (t.budget.spent_usd, t.budget.spent_tokens) == (0.02, 1234)
    assert T.tree_file(tmp_path / "state", t.id).is_file()


def test_engine_failure_is_a_failed_call_with_its_error(tmp_path):
    hooks = T.engine_hooks(_Engine(tmp_path, exit_code=2), tmp_path, builder="claude")
    res = hooks.call("x", "leaf", "build", {"role": "leaf"})
    assert not res.ok and "exit 2" in res.error and "boom" in res.error


def test_a_failed_turn_hook_fails_the_leaf(tmp_path, monkeypatch):
    import rat.hooks

    bad = SimpleNamespace(passed=False, name="lint", exit_code=1, last_line="E501 line too long")
    monkeypatch.setattr(rat.hooks, "run_hooks", lambda *a, **k: [bad])
    res = T.engine_hooks(_Engine(tmp_path), tmp_path, builder="claude").call("x", "leaf", "build", {})
    assert not res.ok and "hook `lint` failed" in res.error


def test_task_event_bridge_publishes_node_events_for_the_roster(tmp_path):
    from rat.runtime import TaskEvent

    q: queue.Queue = queue.Queue()
    seen: list[str] = []
    fake = Fake(planner=[plan(leaf("a"))])
    t = new_tree("goal", tmp_path, "", force_split=True)
    TreeRun(t, fake.hooks(), tmp_path / "state",
            on_event=T.task_event_bridge(q, "p::c", also_call=lambda e: seen.append(e["kind"]))).run()
    evs = [q.get_nowait() for _ in range(q.qsize())]
    assert all(isinstance(e, TaskEvent) for e in evs)
    assert [(e.event_kind, e.goal, e.status) for e in evs if e.goal == "do a"] == [
        ("task", "do a", "pending"), ("done", "do a", "done")]
    assert seen[0] == "tree_start" and seen[-1] == "tree_end"


def test_two_failed_leaves_are_each_replanned_alone(tmp_path):
    fake = Fake(planner=[plan(leaf("A"), leaf("B"), leaf("C", deps=["A", "B"])),
                         json.dumps({"id": "A", "goal": "A again"}), json.dumps({"id": "B", "goal": "B again"})],
                leaf_ok=lambda nid, n: nid == "C" or n == 2)
    t, _ = run(fake, tmp_path, split=True)
    assert t.status == "done", t.reason
    assert [(r, nid) for r, nid, _ in fake.calls] == [
        ("planner", "root"), ("leaf", "A"), ("planner", "A"), ("leaf", "A"),
        ("leaf", "B"), ("planner", "B"), ("leaf", "B"), ("leaf", "C")]


def test_cancel_kills_the_running_leaf_process_group_and_runs_nothing_after(tmp_path):
    import subprocess
    import sys
    import time

    from rat.adapters.base import start_cancel_watcher

    cancel = threading.Event()
    holder: dict = {}
    fake = Fake(planner=[plan(leaf("long"), leaf("never"))])

    def call(prompt, role, mode, meta):
        if role == "planner":
            return fake.call(prompt, role, mode, meta)
        if meta["node_id"] == "never":
            holder["never_ran"] = True
        proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True)
        stop_watch = start_cancel_watcher(proc, cancel)
        holder["proc"] = proc
        try:
            proc.wait(timeout=5)
        finally:
            stop_watch.set()
        return CallResult(text="", ok=proc.returncode == 0, cancelled=cancel.is_set())

    timer = threading.Timer(0.15, cancel.set)
    timer.start()
    t = new_tree("goal", tmp_path, "pytest -q", force_split=True)
    t0 = time.monotonic()
    try:
        TreeRun(t, Hooks(call=call, check=fake.check), tmp_path / "state", cancel_event=cancel).run()
    finally:
        timer.cancel()
    assert time.monotonic() - t0 < 3.0
    assert holder["proc"].poll() is not None
    assert "never_ran" not in holder
    assert t.status == "cancelled" and [n.status for n in t.nodes] == ["waiting", "waiting"]


def test_engine_hooks_forward_the_cancel_event(tmp_path):
    seen = {}
    eng = _Engine(tmp_path)
    real = eng.execute_once

    def execute_once(agent, prompt, workdir, **kw):
        seen["cancel"] = kw.get("cancel_event")
        return real(agent, prompt, workdir, **kw)

    eng.execute_once = execute_once
    cancel = threading.Event()
    T.engine_hooks(eng, tmp_path, builder="claude", cancel_event=cancel).call("x", "leaf", "build", {})
    assert seen["cancel"] is cancel


class _AgyEngine(_Engine):
    def __init__(self, tmp_path, healthy=True):
        super().__init__(tmp_path)
        self.healthy = healthy

    def probe_runtimes(self):
        return (SimpleNamespace(name="agy-gemini", available=True, healthy=self.healthy),
                SimpleNamespace(name="claude", available=True, healthy=True))

    def choose_agent(self, prompt="", runtimes=None):
        return SimpleNamespace(agent="claude")


def test_planner_defaults_to_agy_cheap_when_agy_is_healthy(tmp_path, monkeypatch):
    monkeypatch.setattr(T.shutil, "which", lambda name: "/usr/local/bin/agy" if name == "agy" else None)
    eng = _AgyEngine(tmp_path)
    hooks = T.engine_hooks(eng, tmp_path)
    hooks.call("plan it", "planner", "plan", {})
    hooks.call("do it", "leaf", "build", {})
    assert [(a, m) for a, m, _, _ in eng.seen] == [("agy-cheap", "plan"), ("claude", "build")]


def test_planner_falls_back_when_agy_is_missing_unhealthy_or_a_planner_is_named(tmp_path, monkeypatch):
    monkeypatch.setattr(T.shutil, "which", lambda name: None)
    eng = _AgyEngine(tmp_path)
    T.engine_hooks(eng, tmp_path).call("p", "planner", "plan", {})
    monkeypatch.setattr(T.shutil, "which", lambda name: "/usr/local/bin/agy")
    sick = _AgyEngine(tmp_path, healthy=False)
    T.engine_hooks(sick, tmp_path).call("p", "planner", "plan", {})
    named = _AgyEngine(tmp_path)
    T.engine_hooks(named, tmp_path, planner="codex").call("p", "planner", "plan", {})
    assert [e.seen[0][0] for e in (eng, sick, named)] == ["claude", "claude", "codex"]


# ── needs you: the cap and the quota floor ──────────────────────────────────

def _asker(*answers):
    asked: list[tuple[str, str]] = []
    it = iter(answers)

    def ask(kind, question):
        asked.append((kind, question))
        return next(it)

    return ask, asked


def test_at_the_cap_the_tree_asks_and_a_yes_doubles_the_cap_and_goes_on(tmp_path):
    # direct ($0.30, check fails) -> cap $0.25 reached: ask -> $0.50 -> plan ($0.60) -> ask -> $1.00 -> leaf -> done
    fake = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False, True]}, cost=0.30)
    ask, asked = _asker(True, True)
    hooks = fake.hooks()
    hooks.ask = ask
    t = new_tree("fix", tmp_path, "pytest -q", max_usd=0.25)
    events: list[dict] = []
    TreeRun(t, hooks, tmp_path / "state", on_event=events.append).run()
    assert t.status == "done", t.reason
    assert [k for k, _ in asked] == ["budget", "budget"] and "Double the cap" in asked[0][1]
    assert t.budget.max_usd == 1.0
    kinds = [e["kind"] for e in events]
    assert kinds.index("needs_you") < kinds.index("answered") < kinds.index("budget_raised") < kinds.index("plan_end")
    needs = next(e for e in events if e["kind"] == "needs_you")
    assert needs["status"] == "needs_you" and needs["tree_status"] == "needs_you" and needs["ask"] == "budget"
    assert t.root.status == "failed"  # the node got its own status back after the question


def test_at_the_cap_a_no_stops_the_tree_and_without_an_asker_it_stops_at_once(tmp_path):
    for ask in (lambda k, q: False, None):
        fake = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False]}, cost=0.30)
        hooks = fake.hooks()
        hooks.ask = ask
        t = new_tree("fix", tmp_path, "pytest -q", max_usd=0.25)
        TreeRun(t, hooks, tmp_path / "state").run()
        assert t.status == "stopped" and "dollar cap" in t.reason
        assert fake.roles() == ["leaf"]  # the direct attempt only; the plan call was never made


class Floor(Fake):
    """The first build call finds its lane under the quota floor; a call with over_floor=True runs."""

    def __init__(self, **kw):
        super().__init__(**kw)
        self.metas: list[dict] = []

    def call(self, prompt, role, mode, meta):
        self.metas.append(dict(meta))
        if not meta.get("over_floor") and len(self.metas) == 1:
            return CallResult(text="", ok=False, blocked="claude quota is under the 15% floor (7d 9% left)",
                              lane="claude")
        res = super().call(prompt, role, mode, meta)
        res.lane = "claude"
        return res


def test_under_the_quota_floor_without_an_asker_the_tree_pauses_and_resume_runs_it(tmp_path):
    fake = Floor(checks={"pytest -q": [True]})
    t, events = run(fake, tmp_path)
    assert t.status == "paused" and "15% floor" in t.reason
    assert fake.calls == [] and t.budget.calls == 0  # nothing ran, nothing charged
    t2 = T.load_tree(tmp_path / "state", t.id)
    assert t2.root.status == "waiting"  # a paused tree shows no step as still running
    assert events[-1]["kind"] == "tree_end" and events[-1]["tree_status"] == "paused"
    TreeRun(t2, fake.hooks(), tmp_path / "state").run()
    assert t2.status == "done", t2.reason
    assert t2.root.lane == "claude" and t2.root.calls == 1


def test_under_the_quota_floor_a_yes_runs_the_call_past_the_floor(tmp_path):
    fake = Floor(checks={"pytest -q": [True]})
    ask, asked = _asker(True)
    hooks = fake.hooks()
    hooks.ask = ask
    t = new_tree("fix", tmp_path, "pytest -q")
    TreeRun(t, hooks, tmp_path / "state").run()
    assert t.status == "done", t.reason
    assert [k for k, _ in asked] == ["quota"] and "Run this call anyway?" in asked[0][1]
    assert fake.metas[-1].get("over_floor") is True


def test_quota_floor_reason_names_the_pool_what_is_left_and_when_it_reopens(monkeypatch):
    from rat import quota_screen

    q = quota_screen.PoolQuota(pool="claude", d7_rem=9.0, h5_rem=80.0, source="exact", age_s=10, spent_tokens=0,
                               d7_reset_in=2 * 86400.0, h5_reset_in=3600.0, h5_reset_exact=True, eta_s=None,
                               lanes=("claude",), floor=15)
    monkeypatch.setattr(quota_screen, "build_quota_report", lambda store, cfg: [q])
    eng = SimpleNamespace(store=None, cfg=None)
    why = T.quota_floor_reason(eng, "claude")
    assert why.startswith("claude quota is under the 15% floor") and "7d 9% left" in why and "reopens in 2d" in why
    assert T.quota_floor_reason(eng, "ollama") == ""  # no quota, never blocked
    ok = quota_screen.PoolQuota(**{**q.__dict__, "d7_rem": 60.0})
    monkeypatch.setattr(quota_screen, "build_quota_report", lambda store, cfg: [ok])
    assert T.quota_floor_reason(eng, "claude") == ""


# ── shared-cache experiment (phase 3) ───────────────────────────────────────

def test_fork_saves_the_planner_session_and_every_leaf_forks_it(tmp_path):
    seen: list[tuple[str, str, str]] = []  # (role, node, session asked for)
    fake = Fake(planner=[plan(leaf("a"), leaf("b", deps=["a"]))], checks={"pytest -q": [False, True]})

    def call(prompt, role, mode, meta):
        seen.append((role, meta["node_id"], meta.get("session", "")))
        res = fake.call(prompt, role, mode, meta)
        if meta.get("session") == "__NEW__":
            res.session_id = "explore-1"
        return res

    t = new_tree("fix the bug", tmp_path, "pytest -q", fork=True)
    events: list[dict] = []
    TreeRun(t, Hooks(call=call, check=fake.check), tmp_path / "state", on_event=events.append).run()
    assert t.status == "done", t.reason
    assert seen == [("leaf", "root", ""), ("planner", "root", "__NEW__"),
                    ("leaf", "a", "fork:explore-1"), ("leaf", "b", "fork:explore-1")]
    assert t.explore_session == "explore-1"
    assert "leaves fork session explore-" in next(e for e in events if e["kind"] == "plan_end")["detail"]
    again = T.load_tree(tmp_path / "state", t.id)
    assert again.fork and again.explore_session == "explore-1"


def test_without_fork_no_call_asks_for_a_session(tmp_path):
    seen: list[str] = []
    fake = Fake(planner=[plan(leaf("a"))])

    def call(prompt, role, mode, meta):
        seen.append(meta.get("session", ""))
        return fake.call(prompt, role, mode, meta)

    t = new_tree("fix the bug", tmp_path, "pytest -q", force_split=True)
    TreeRun(t, Hooks(call=call, check=fake.check), tmp_path / "state").run()
    assert seen == ["", ""] and not t.explore_session


def test_engine_hooks_pass_the_session_and_return_its_id(tmp_path):
    got: dict = {}

    class Eng:
        cfg = SimpleNamespace(default_timeout=10)

        def execute_once(self, lane, prompt, workdir, **kw):
            got.update(kw)
            r = SimpleNamespace(exit_code=0, cost_usd=0.01, total_tokens=5, model="haiku", diff="",
                                conversation_id="new-sess")
            return SimpleNamespace(result=r, response_text="ok")

    hooks = T.engine_hooks(Eng(), tmp_path, planner="claude", builder="claude", quota_floor=False)
    res = hooks.call("plan it", "planner", "plan", {"node_id": "root", "session": "__NEW__"})
    assert got["conversation_id"] == "__NEW__" and "session" not in got["call_meta"]
    assert res.session_id == "new-sess"
    got.clear()
    res = hooks.call("plan it", "planner", "plan", {"node_id": "root"})
    assert "conversation_id" not in got and res.session_id == ""
