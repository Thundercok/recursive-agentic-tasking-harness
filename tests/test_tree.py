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
    if not check:
        d["no_check"] = "test"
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
    assert 'give "no_check"\nwith the reason instead' in replan_prompt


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


# ── order edges ──────────────────────────────────────────────────────────────

def test_steps_sharing_a_file_are_ordered_and_the_order_is_reported(tmp_path):
    fake = Fake(planner=[plan(leaf("a", files=["x.py"]), leaf("b", files=["x.py"]))])
    t, events = run(fake, tmp_path, split=True)
    assert t.nodes[1].after == ["a"]
    notes = [e for e in events if e["kind"] == "plan_note"]
    assert [T.format_event(e) for e in notes] == ["  order: b waits for a: both may change x.py"]
    assert T.load_tree(tmp_path / "state", t.id).nodes[1].after == ["a"]


def test_the_serial_loop_runs_a_step_after_the_one_it_waits_for(tmp_path):
    """a needs c, and b waits for a (same file): b is ready first by dependencies alone, but must not run first."""
    p = plan(leaf("a", deps=["c"], files=["x.py"]), leaf("b", files=["x.py"]), leaf("c", files=["y.py"]))
    fake = Fake(planner=[p])
    t, _ = run(fake, tmp_path, split=True)
    assert [nid for r, nid, _ in fake.calls if r == "leaf"] == ["c", "a", "b"]


def test_a_replacement_needing_a_step_that_already_ran_after_it_can_still_resume(tmp_path):
    """a is skipped (c failed), so b, which only waits for a, runs; a's later replan may then depend on b."""
    p = plan(leaf("a", deps=["c"], files=["x"]), leaf("b", files=["x"]), leaf("c", files=["y"]))
    fake = Fake(planner=[p, '{"give_up": true}'], leaf_ok=lambda nid, n: nid != "c")
    t, _ = run(fake, tmp_path, split=True)
    assert [n.status for n in t.nodes] == ["skipped", "done", "failed"]
    replacement = json.dumps({"id": "a", "goal": "again", "depends_on": ["b"], "no_check": "test"})
    fake2 = Fake(planner=[replacement], leaf_ok=lambda nid, n: nid != "a")
    second = TreeRun(T.load_tree(tmp_path / "state", t.id), fake2.hooks(), tmp_path / "state").run()
    assert second.nodes[0].depends_on == ["b"]
    third = TreeRun(T.load_tree(tmp_path / "state", t.id), Fake().hooks(), tmp_path / "state").run()
    assert third.status == "done", third.reason


def test_a_replacement_without_a_check_or_a_reason_is_refused(tmp_path):
    fake = Fake(planner=[plan(leaf("a")), json.dumps({"id": "a", "goal": "again"})], leaf_ok=lambda nid, n: False)
    t, events = run(fake, tmp_path, split=True)
    assert (t.nodes[0].goal, fake.attempts["a"]) == ("do a", 1)
    assert "give a check" in next(e["detail"] for e in events if e["kind"] == "replan_end")


def test_a_replacements_reason_for_no_check_replaces_the_old_check(tmp_path):
    new = json.dumps({"id": "a", "goal": "again", "no_check": "docs only"})
    fake = Fake(planner=[plan(leaf("a", check="true")), new], leaf_ok=lambda nid, n: n == 2)
    t, _ = run(fake, tmp_path, split=True)
    assert (t.nodes[0].check, t.nodes[0].no_check, t.nodes[0].status) == ("", "docs only", "done")


def test_a_tree_saved_without_after_or_no_check_still_loads_and_resumes(tmp_path):
    fake = Fake(planner=[plan(leaf("a"), leaf("b"))], leaf_ok=lambda nid, n: nid != "b")
    fake.planner.append('{"give_up": true}')
    t, _ = run(fake, tmp_path, split=True)
    fp = T.tree_file(tmp_path / "state", t.id)
    d = json.loads(fp.read_text())
    for n in [d["root"], *d["nodes"]]:
        del n["after"], n["no_check"]
    fp.write_text(json.dumps(d))
    old = T.load_tree(tmp_path / "state", t.id)
    assert [(n.after, n.no_check) for n in old.nodes] == [([], ""), ([], "")]
    assert TreeRun(old, Fake().hooks(), tmp_path / "state").run().status == "done"  # not validated again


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
                         json.dumps({"id": "A", "goal": "A again", "no_check": "test"}),
                         json.dumps({"id": "B", "goal": "B again", "no_check": "test"})],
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
        self.cfg.default_order = ("claude", "agy-gemini")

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


def test_the_planner_is_never_agy_when_it_is_not_among_the_users_lanes(tmp_path, monkeypatch):
    monkeypatch.setattr(T.shutil, "which", lambda name: "/usr/local/bin/agy")
    for order, lane in ((("ollama",), "claude"), (("ollama", "agy"), "agy-cheap")):
        eng = _AgyEngine(tmp_path)
        eng.cfg.default_order = order
        assert T.default_planner(eng, "p") == lane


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


# ── the local lane: never by itself while a cloud lane is installed ──────────

def _runtimes(**healthy):
    """Installed lanes by name (`agy_claude=False`: installed, but out of quota); ollama is always ready."""
    from rat.outcomes import RuntimeStatus

    lanes = {k.replace("_", "-"): v for k, v in healthy.items()}
    return tuple(RuntimeStatus(n, True, f"/bin/{n}", ok, "ready" if ok else "quota low (7d 3%)")
                 for n, ok in lanes.items()) + (RuntimeStatus("ollama", True, "/bin/ollama", True, "local"),)


def _routed(tmp_path, monkeypatch, runtimes, order=None, cost=None, also_low=()):
    """A real engine (real routing) whose lanes are `runtimes`; no lane runs, the calls land in `eng.ran`. The pools
    of unhealthy lanes, and `also_low`, are under the floor."""
    from rat import quota_screen
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine

    cfg = WakeupConfig(state_dir=tmp_path / "state", **({"default_order": order} if order else {}))
    eng = WakeupEngine(cfg)
    eng.ran = []
    low = [quota_screen.PoolQuota(pool=pool, d7_rem=3.0, h5_rem=80.0, source="exact", age_s=10, spent_tokens=0,
                                  d7_reset_in=2 * 86400.0, h5_reset_in=3600.0, h5_reset_exact=True, eta_s=None,
                                  lanes=(pool,), floor=15)
           for pool in quota_screen.POOLS
           if pool in also_low or any(r.name == pool and not r.healthy for r in runtimes)]
    monkeypatch.setattr(quota_screen, "build_quota_report", lambda store, cfg: low)
    monkeypatch.setattr(eng, "probe_runtimes", lambda: runtimes)
    has_agy = any(r.name.startswith("agy-") for r in runtimes)
    monkeypatch.setattr(T.shutil, "which", lambda name: "/bin/agy" if name == "agy" and has_agy else None)

    def execute_once(lane, prompt, workdir, **kw):
        eng.ran.append(lane)
        r = SimpleNamespace(exit_code=0, cost_usd=cost, total_tokens=1234, diff="", stderr="", cancelled=False)
        return SimpleNamespace(result=r, response_text="done")

    monkeypatch.setattr(eng, "execute_once", execute_once)
    return eng


TASK = "Refactor the slug and money modules, then debug the failing tests in both of them"


@pytest.mark.parametrize("role,mode,lanes,lane,pool", [
    ("planner", "plan", {"agy_claude": False, "agy_gemini": False, "claude": False}, "agy-cheap", "agy-gemini"),
    ("planner", "plan", {"claude": False}, "claude", "claude"),
    ("leaf", "build", {"agy_claude": False, "agy_gemini": False, "claude": False}, "agy-claude", "agy-claude"),
    ("leaf", "build", {"claude": False}, "claude", "claude"),
])
def test_with_every_cloud_lane_out_the_call_is_blocked_and_a_yes_runs_the_cloud_lane(
        tmp_path, monkeypatch, role, mode, lanes, lane, pool):
    eng = _routed(tmp_path, monkeypatch, _runtimes(**lanes))
    hooks = T.engine_hooks(eng, tmp_path)
    res = hooks.call(TASK, role, mode, {})
    assert eng.ran == [] and not res.ok and res.lane == lane
    assert res.blocked.startswith(f"{pool} quota is under the 15% floor") and "reopens in 2d" in res.blocked
    res = hooks.call(TASK, role, mode, {"over_floor": True})
    assert eng.ran == [lane] and res.ok and res.lane == lane


def test_an_unhealthy_lane_without_a_quota_says_what_is_wrong_with_it(tmp_path, monkeypatch):
    from dataclasses import replace

    gemini, ollama = _runtimes(gemini=False)
    eng = _routed(tmp_path, monkeypatch, (replace(gemini, note="needs a sign-in"), ollama), order=("gemini", "ollama"))
    res = T.engine_hooks(eng, tmp_path).call(TASK, "leaf", "build", {})
    assert eng.ran == [] and res.lane == "gemini" and res.blocked == "gemini is not ready: needs a sign-in"


@pytest.mark.parametrize("meta", [{}, {"over_floor": True}])
def test_a_healthy_lane_with_an_old_reading_runs_instead_of_the_local_model(tmp_path, monkeypatch, meta):
    from dataclasses import replace

    agy, claude, gemini, ollama = _runtimes(agy_claude=False, claude=True, gemini=True)
    old = (agy, replace(gemini, quota_trust="stale"), replace(claude, quota_trust="stale"), ollama)
    eng = _routed(tmp_path, monkeypatch, old, order=("agy-claude", "claude", "gemini", "ollama"))
    routine = "Rename the helper in slug.py\nand update its callers"
    assert eng.choose_agent(prompt=routine).agent == "ollama"  # routing passes over the old readings
    res = T.engine_hooks(eng, tmp_path).call(routine, "leaf", "build", dict(meta))
    assert res.ok and eng.ran == ["claude"]  # healthy, and before gemini in the order


@pytest.mark.parametrize("goal,order", [("What is a monad?", None), ("fix typo in README.md", ("ollama", "claude"))])
def test_a_small_goal_does_not_send_a_tree_to_the_local_model_either(tmp_path, monkeypatch, goal, order):
    for healthy in (True, False):
        eng = _routed(tmp_path, monkeypatch, _runtimes(claude=healthy), order=order)
        assert eng.choose_agent(prompt=goal).agent == "ollama"
        res = T.engine_hooks(eng, tmp_path).call(goal, "leaf", "build", {})
        assert (eng.ran, bool(res.blocked), res.lane) == (["claude"] if healthy else [], not healthy, "claude")


def test_the_local_lane_runs_when_named_alone_or_without_the_floor(tmp_path, monkeypatch):
    out = _runtimes(agy_claude=False, claude=False)
    named = _routed(tmp_path, monkeypatch, out)
    hooks = T.engine_hooks(named, tmp_path, planner="ollama", builder="local")
    assert hooks.call(TASK, "planner", "plan", {}).ok and hooks.call(TASK, "leaf", "build", {}).ok
    assert named.ran == ["ollama", "local"]

    alone = _routed(tmp_path, monkeypatch, _runtimes())  # the only lane installed
    hooks = T.engine_hooks(alone, tmp_path)
    assert hooks.call(TASK, "planner", "plan", {}).ok and hooks.call(TASK, "leaf", "build", {}).ok
    assert alone.ran == ["ollama", "ollama"]

    no_floor = _routed(tmp_path, monkeypatch, out)
    hooks = T.engine_hooks(no_floor, tmp_path, quota_floor=False)
    assert hooks.call(TASK, "planner", "plan", {}).ok and hooks.call(TASK, "leaf", "build", {}).ok
    assert no_floor.ran == ["ollama", "ollama"]


def test_a_tree_with_every_cloud_lane_out_pauses_before_any_call(tmp_path, monkeypatch):
    eng = _routed(tmp_path, monkeypatch, _runtimes(claude=False))
    t = T.run_tree(eng, tmp_path, TASK, force_split=True)
    assert t.status == "paused" and "claude quota is under" in t.reason
    assert eng.ran == [] and t.budget.calls == 0


@pytest.mark.parametrize("reopened", [True, False])  # the quota came back, or the user says yes
def test_a_tree_paused_with_every_cloud_lane_out_resumes_on_the_cloud_lane(tmp_path, monkeypatch, reopened):
    paused = T.run_tree(_routed(tmp_path, monkeypatch, _runtimes(claude=False)), tmp_path, TASK)
    assert paused.status == "paused"
    eng = _routed(tmp_path, monkeypatch, _runtimes(claude=reopened))
    ask, asked = _asker(*([] if reopened else [True]))
    t = T.run_tree(eng, tmp_path, resume_id=paused.id, ask=ask)
    assert (t.status, t.root.status, t.root.lane) == ("unverified", "done", "claude")  # no project check here
    assert eng.ran == ["claude"] and len(asked) == (0 if reopened else 1)


@pytest.mark.parametrize("role,mode,lanes,also_low,lane", [
    # agy-cheap draws from the low agy-gemini pool
    ("planner", "plan", {"agy_claude": True, "agy_gemini": False, "claude": True}, (), "agy-claude"),
    # a lane under the floor itself is not the way out
    ("planner", "plan", {"agy_claude": True, "agy_gemini": False, "claude": True}, ("agy-claude",), "claude"),
    ("leaf", "build", {"agy_claude": True, "claude": True}, ("agy-claude",), "claude"),
])
def test_a_routed_lane_under_the_floor_gives_way_to_a_healthy_one_without_a_question(
        tmp_path, monkeypatch, role, mode, lanes, also_low, lane):
    eng = _routed(tmp_path, monkeypatch, _runtimes(**lanes), also_low=also_low)
    res = T.engine_hooks(eng, tmp_path).call(TASK, role, mode, {})
    assert not res.blocked and eng.ran == [lane] and res.lane == lane


def test_a_named_lane_under_the_floor_is_blocked_though_another_is_healthy(tmp_path, monkeypatch):
    eng = _routed(tmp_path, monkeypatch, _runtimes(agy_claude=True, agy_gemini=False, claude=True))
    hooks = T.engine_hooks(eng, tmp_path, planner="agy-cheap", builder="agy-gemini")
    plan_call, build_call = hooks.call(TASK, "planner", "plan", {}), hooks.call(TASK, "leaf", "build", {})
    assert eng.ran == [] and plan_call.blocked and build_call.blocked
    assert (plan_call.lane, build_call.lane) == ("agy-cheap", "agy-gemini")


def test_the_plan_prompt_speaks_of_a_direct_attempt_only_when_there_was_one(tmp_path):
    fake = Fake(planner=[plan(leaf("a"))])
    run(fake, tmp_path, split=True)
    prompt = next(p for r, _, p in fake.calls if r == "planner")
    assert "direct attempt" not in prompt and prompt.startswith("Plan this task as a small tree of steps.")
    assert "fix the bug" in prompt

    # cancelled during the plan call and resumed: the attempt was still made, and its errors still reach the planner
    fake = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False, True]})
    real, held = fake.call, []

    def call(prompt, role, mode, meta):
        if role == "planner" and not held:
            held.append(prompt)
            return CallResult(text="", ok=False, cancelled=True)
        return real(prompt, role, mode, meta)

    t = new_tree("fix the bug", tmp_path, "pytest -q")
    TreeRun(t, Hooks(call=call, check=fake.check), tmp_path / "state").run()
    assert (t.status, t.root.status) == ("cancelled", "waiting")
    TreeRun(T.load_tree(tmp_path / "state", t.id), Hooks(call=call, check=fake.check), tmp_path / "state").run()
    resumed = next(p for r, _, p in fake.calls if r == "planner")
    assert resumed == held[0] and "FAILED tests/x.py::t" in resumed
    assert resumed.startswith("A direct attempt at this task did not pass its check. Plan the rest")
    assert resumed.endswith("- Do not redo what the direct attempt already got right.")


def test_the_planner_waits_for_agy_only_when_the_order_has_it(tmp_path, monkeypatch):
    out = _runtimes(agy_claude=False, agy_gemini=False, claude=False)
    only_local = _routed(tmp_path, monkeypatch, out, order=("ollama",))
    assert not T.engine_hooks(only_local, tmp_path).call(TASK, "planner", "plan", {}).blocked
    assert only_local.ran == ["ollama"]
    no_agy = _routed(tmp_path, monkeypatch, out, order=("claude", "ollama"))
    res = T.engine_hooks(no_agy, tmp_path).call(TASK, "planner", "plan", {})
    assert no_agy.ran == [] and res.lane == "claude" and res.blocked.startswith("claude quota")


def test_a_local_call_is_free_and_its_tokens_count_but_an_unpriced_cloud_call_is_not_free(tmp_path, monkeypatch):
    for lane, usd, unpriced in (("ollama", 0.0, 0), ("local", 0.0, 0), ("claude", T.UNPRICED_CALL_USD, 1)):
        eng = _routed(tmp_path, monkeypatch, _runtimes(claude=True))
        t = T.run_tree(eng, tmp_path, TASK, builder=lane)
        assert eng.ran == [lane]
        b = t.budget
        assert (b.spent_usd, b.unpriced_calls, b.spent_tokens, b.calls) == (usd, unpriced, 1234, 1), lane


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


# ── repair: the project check fails after the steps ──────────────────────────

def _fixes(t):
    return [(n.id, n.status) for n in t.nodes if n.repair]


def _resume(t, fake, tmp_path, **kw):
    return TreeRun(T.load_tree(tmp_path / "state", t.id), fake.hooks(), tmp_path / "state", **kw).run()


class Numbered(Fake):
    """Each failed check reports its own number, so a prompt shows which failure it was given."""

    def check(self, cmd):
        out = super().check(cmd)
        out.output = out.output and f"noise\nFAILED tests/x.py::t{len(self.check_runs)}"
        return out


def test_a_failed_project_check_is_repaired_and_checked_again(tmp_path):
    goal = "fix the bug\n" + "and keep every word of a long goal " * 30 + "to the end"
    fake = Numbered(planner=[plan(leaf("a"), leaf("b"))], checks={"pytest -q": [False, False, True]})
    t, events = run(fake, tmp_path, goal=goal)
    assert t.status == "done", t.reason
    assert [(r, nid) for r, nid, _ in fake.calls] == [("leaf", "root"), ("planner", "root"), ("leaf", "a"),
                                                      ("leaf", "b"), ("leaf", "fix1")]
    prompt = fake.calls[-1][2]
    assert goal in prompt and "pytest -q" in prompt
    assert "FAILED tests/x.py::t2" in prompt and "::t1" not in prompt and "noise" not in prompt
    assert "Do not weaken, skip or delete tests, and do not change the check." in prompt
    fix = t.nodes[-1]
    assert (fix.id, fix.status, fix.depth, fix.files, fix.depends_on, fix.check) == ("fix1", "done", 1, [], [], "")
    assert fix.no_check and fake.check_runs == ["pytest -q"] * 3
    assert [n.id for n in t.leaves()] == ["a", "b"]
    shown = [T.format_event(e) for e in events if e["node"] == "fix1"]
    assert shown == ["  ▸ fix1: make the project check pass (fix1): pytest -q (attempt 1)",
                     "  ✓ fix1 done · worked on fix1"]


def test_repair_stops_after_two_rounds(tmp_path):
    fake = Numbered(planner=[plan(leaf("a"))], checks={"pytest -q": [False]})
    t, _ = run(fake, tmp_path, split=True)
    assert (t.status, _fixes(t)) == ("failed", [("fix1", "done"), ("fix2", "done")])
    assert "::t1" in fake.calls[-2][2] and "::t2" in fake.calls[-1][2]  # each round gets the newest failure
    assert t.root.error_lines == ["FAILED tests/x.py::t3"] and t.reason.endswith("::t3")
    # a resume checks first, may add two more, and counts on from the last one
    again = Numbered(checks={"pytest -q": [False]})
    t2 = _resume(t, again, tmp_path)
    assert (t2.status, [nid for _, nid, _ in again.calls], len(again.check_runs)) == ("failed", ["fix3", "fix4"], 3)
    done = Fake()
    assert _resume(t, done, tmp_path).status == "done" and done.calls == []


@pytest.mark.parametrize("raises", [False, True])
def test_a_repair_that_fails_uses_its_round_and_the_check_still_runs(tmp_path, raises):
    fake = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False, True]}, leaf_ok=lambda nid, n: nid == "a")
    real = fake.call

    def call(prompt, role, mode, meta):
        if raises and meta["node_id"] == "fix1":
            raise OSError("Error: fix1 broke on attempt 1")
        return real(prompt, role, mode, meta)

    fake.call = call
    t, _ = run(fake, tmp_path, split=True)
    assert (t.status, _fixes(t)) == ("done", [("fix1", "failed")])
    assert t.nodes[-1].error_lines == ["Error: fix1 broke on attempt 1"]


def test_a_resume_does_not_run_failed_repairs_as_steps(tmp_path):
    fake = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False]}, leaf_ok=lambda nid, n: nid == "a")
    t, _ = run(fake, tmp_path, split=True)
    assert (t.status, _fixes(t)) == ("failed", [("fix1", "failed"), ("fix2", "failed")])
    again = Fake()
    t2 = _resume(t, again, tmp_path)
    assert (t2.status, again.calls, _fixes(t2)) == ("done", [], [("fix1", "failed"), ("fix2", "failed")])


@pytest.mark.parametrize("how", ["cancelled", "stopped", "paused"])
def test_a_repair_that_is_stopped_ends_and_the_resume_starts_with_the_check(tmp_path, how):
    cancel = threading.Event()
    fake = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False]}, cost=0.1)
    real = fake.call

    def call(prompt, role, mode, meta):
        if meta["node_id"] == "fix1" and how == "cancelled":
            cancel.set()
        if meta["node_id"] == "fix1" and how == "paused":
            return CallResult(text="", ok=False, blocked="quota is under the floor", lane="claude")
        return real(prompt, role, mode, meta)

    fake.call = call
    t = new_tree("goal", tmp_path, "pytest -q", force_split=True, max_usd=0.2 if how == "stopped" else 5.0)
    TreeRun(t, fake.hooks(), tmp_path / "state", cancel_event=cancel).run()
    assert (t.status, t.phase, _fixes(t)) == (how, "root_check", [("fix1", "failed")])
    assert "FAILED" in t.nodes[-1].error_lines[0]
    order: list[str] = []
    again = Fake(checks={"pytest -q": [False, True]}, cost=0.0)
    check, call2 = again.check, again.call
    again.check = lambda cmd: (order.append("check"), check(cmd))[1]
    again.call = lambda p, r, m, meta: (order.append(meta["node_id"]), call2(p, r, m, meta))[1]
    saved = T.load_tree(tmp_path / "state", t.id)
    saved.budget.max_usd = 5.0
    t2 = TreeRun(saved, again.hooks(), tmp_path / "state").run()
    assert (t2.status, order) == ("done", ["check", "fix2", "check"])
    assert _fixes(t2) == [("fix1", "failed"), ("fix2", "done")]


def test_a_repair_running_when_rat_was_killed_is_not_started_again(tmp_path):
    fake = Fake(planner=[plan(leaf("a"))], checks={"pytest -q": [False]})
    real = fake.call

    def call(prompt, role, mode, meta):
        if meta["node_id"] == "fix1":
            raise KeyboardInterrupt("power cut")
        return real(prompt, role, mode, meta)

    fake.call = call
    t = new_tree("goal", tmp_path, "pytest -q", force_split=True)
    with pytest.raises(KeyboardInterrupt):
        TreeRun(t, fake.hooks(), tmp_path / "state").run()
    saved = T.load_tree(tmp_path / "state", t.id)
    assert (saved.phase, _fixes(saved)) == ("root_check", [("fix1", "running")])
    again = Fake()
    t2 = _resume(t, again, tmp_path)
    assert (t2.status, again.calls, _fixes(t2)) == ("done", [], [("fix1", "failed")])


def test_a_planned_step_called_fix1_in_an_old_tree_still_runs_and_repairs_count_on_from_it(tmp_path):
    t = new_tree("goal", tmp_path, "pytest -q", force_split=True)
    d = t.to_dict()
    node = T.asdict(T.Node(id="fix1", goal="planned"))
    del node["repair"]
    d.update(phase="leaves", nodes=[node])
    fake = Fake(checks={"pytest -q": [False, True]})
    t2 = TreeRun(T.Tree.from_dict(d), fake.hooks(), tmp_path / "state").run()
    assert (t2.status, [nid for _, nid, _ in fake.calls]) == ("done", ["fix1", "fix2"])


def test_a_direct_attempt_whose_check_fails_is_planned_not_repaired(tmp_path):
    fake = Fake(planner=["no", "no"], checks={"pytest -q": [False]})
    t, _ = run(fake, tmp_path)
    assert (t.status, t.nodes, fake.roles()) == ("failed", [], ["leaf", "planner", "planner"])


# ── stuck: steps failed and nothing is ready ─────────────────────────────────

def _run_asking(fake, tmp_path, ask, **kw):
    hooks = fake.hooks()
    hooks.ask = ask
    t = new_tree("goal", tmp_path, "pytest -q", force_split=True)
    events: list[dict] = []
    TreeRun(t, hooks, tmp_path / "state", on_event=events.append, **kw).run()
    return t, events


def _stuck_plan():
    return plan(leaf("c"), leaf("g", children=[leaf("a"), leaf("k")]), leaf("b", deps=["g"]))


def test_stuck_steps_ask_once_and_a_yes_reruns_only_them(tmp_path):
    fake = Fake(planner=[_stuck_plan(), '{"give_up": true}'], leaf_ok=lambda nid, n: nid != "a" or n > 1)
    ask, asked = _asker(True)
    t, events = _run_asking(fake, tmp_path, ask)
    assert t.status == "done", t.reason
    assert asked == [("stuck", "a, b could not be finished: Error: a broke on attempt 1. Try them again?")]
    assert fake.attempts == {"c": 1, "a": 2, "k": 1, "b": 1}
    assert {n.id: n.status for n in t.nodes} == dict.fromkeys(["c", "g", "a", "k", "b"], "done")
    assert "Error: a broke on attempt 1" in [p for _, nid, p in fake.calls if nid == "a"][-1]
    assert next(e["node"] for e in events if e["kind"] == "needs_you") == "a"


def test_a_retry_that_fails_again_is_replanned_but_not_asked_about_again(tmp_path):
    fake = Fake(planner=[_stuck_plan(), '{"give_up": true}', '{"give_up": true}'], leaf_ok=lambda nid, n: nid != "a")
    ask, asked = _asker(True)  # a second question would raise StopIteration
    t, _ = _run_asking(fake, tmp_path, ask)
    assert (t.status, len(asked), fake.attempts["a"], fake.planner) == ("failed", 1, 2, [])
    assert t.reason == "leaves not done: a, b"
    hooks = Fake(leaf_ok=lambda nid, n: nid != "a").hooks()
    hooks.ask, asked = _asker(False)
    t2 = TreeRun(T.load_tree(tmp_path / "state", t.id), hooks, tmp_path / "state").run()
    assert (t2.status, [k for k, _ in asked]) == ("failed", ["stuck"])  # a resume may ask again


def test_stuck_without_an_asker_fails_and_stays_resumable(tmp_path):
    for ask in (None, lambda k, q: False):
        fake = Fake(planner=[_stuck_plan(), '{"give_up": true}'], leaf_ok=lambda nid, n: nid != "a")
        t, _ = _run_asking(fake, tmp_path, ask)
        assert (t.status, t.reason, fake.attempts["a"]) == ("failed", "leaves not done: a, b", 1)
        assert next(n for n in t.nodes if n.id == "a").status == "failed"
        again = Fake()
        assert _resume(t, again, tmp_path).status == "done"
        assert [nid for _, nid, _ in again.calls] == ["a", "b"]


@pytest.mark.parametrize("how", ["cancel", "kill at the question", "kill after a yes"])
def test_ending_the_run_at_the_stuck_question_leaves_the_steps_to_the_resume(tmp_path, how):
    cancel = threading.Event()

    def ask(kind, question):
        if how == "kill at the question":
            saved.append(T.list_trees(tmp_path / "state")[0])
        if how != "kill after a yes":
            cancel.set()
        return True

    def on_event(ev):
        if ev["kind"] == "answered":
            saved.append(T.list_trees(tmp_path / "state")[0])

    saved: list[T.Tree] = []
    fake = Fake(planner=[_stuck_plan(), '{"give_up": true}', '{"give_up": true}'], leaf_ok=lambda nid, n: nid != "a")
    hooks = fake.hooks()
    hooks.ask = ask
    t = new_tree("goal", tmp_path, "pytest -q", force_split=True)
    TreeRun(t, hooks, tmp_path / "state", on_event=on_event, cancel_event=cancel).run()
    assert how == "kill after a yes" or (t.status, fake.attempts["a"]) == ("cancelled", 1)
    again = Fake()
    t2 = TreeRun(saved[0] if saved else t, again.hooks(), tmp_path / "state").run()
    assert (t2.status, [nid for _, nid, _ in again.calls]) == ("done", ["a", "b"])


def test_no_stuck_question_when_the_tree_was_stopped(tmp_path):
    fake = Fake(planner=[plan(leaf("a"), leaf("b")), '{"give_up": true}'], leaf_ok=lambda nid, n: nid != "a", cost=1.0)
    ask, asked = _asker(True, False)  # before a's replan, then before b, with a already failed
    hooks = fake.hooks()
    hooks.ask = ask
    t = new_tree("goal", tmp_path, "pytest -q", force_split=True, max_usd=1.5)
    TreeRun(t, hooks, tmp_path / "state").run()
    assert (t.status, [k for k, _ in asked]) == ("stopped", ["budget", "budget"])


# ── proof: does a test fail without the change ───────────────────────────────

class Proof(Fake):
    """`answers` are what the proof says, popped in order; an exception is raised, a function is called."""

    def __init__(self, *answers, **kw):
        super().__init__(**kw)
        self.answers, self.asked, self.snapshots = list(answers), [], 0

    def snapshot(self):
        self.snapshots += 1
        return f"tree{self.snapshots}"

    def prove(self, start, cmd):
        self.asked.append((start, cmd))
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return answer() if callable(answer) else answer

    def hooks(self):
        return Hooks(call=self.call, check=self.check, snapshot=self.snapshot, prove=self.prove)


LONG_CHECK = "pytest -q " + "tests/test_a_long_name.py " * 5


@pytest.mark.parametrize("split", [False, True])
@pytest.mark.parametrize("answer, status, phrase", [
    ("proven", "done", "a test fails without this change"),
    ("not_proven", "unverified", "no test fails without this change"),
    ("tests_only", "done", ""),
    ("no_change", "unverified", "nothing changed"),
    ("unknown", "done", "could not be tested on the old code"),
    (ValueError("a bug"), "done", "could not be tested on the old code"),
])
def test_the_proof_decides_how_a_passed_check_ends_the_tree(tmp_path, split, answer, status, phrase):
    fake = Proof(answer, planner=[plan(leaf("a"))])
    t, events = run(fake, tmp_path, split=split, root_check=LONG_CHECK)
    assert (t.status, t.phase) == (status, "end")
    assert phrase in t.reason[:79] and t.reason.startswith("root check passed")  # in sight on an 80 column row
    assert phrase or t.reason == f"root check passed: {T._clip(LONG_CHECK, 120)}"
    assert fake.asked == [("tree1", LONG_CHECK)]  # the folder before anything was done
    assert t.proof == (answer if isinstance(answer, str) else "unknown")
    saved = T.load_tree(tmp_path / "state", t.id)
    assert (saved.start_tree, saved.proof, saved.reason) == ("tree1", t.proof, t.reason)
    shown = [T.format_event(e) for e in events if e["kind"] == "proof_start"]
    assert len(shown) == 1 and len(shown[0]) < 78


def test_no_proof_for_a_failed_check_and_without_a_hook_or_a_start(tmp_path):
    failing = Proof(planner=[plan(leaf("a"))], checks={"pytest -q": [False]})
    assert run(failing, tmp_path)[0].status == "failed" and failing.asked == []
    assert run(Proof(), tmp_path, root_check="")[0].status == "unverified"  # nothing to prove with

    no_git = Proof()
    no_git.snapshot = lambda: None
    t, events = run(no_git, tmp_path)
    assert (t.status, t.reason, t.proof, no_git.asked) == ("done", "root check passed: pytest -q", "", [])
    assert "proof_start" not in [e["kind"] for e in events]

    def broken():
        raise OSError("disk full")

    no_disk = Proof(planner=[plan(leaf("a"))])
    hooks, real = no_disk.hooks(), no_disk.call

    def call(*args):  # the disk has room again once the work begins
        hooks.snapshot = no_disk.snapshot
        return real(*args)

    hooks.snapshot, hooks.call = broken, call
    t = new_tree("goal", tmp_path, "pytest -q", force_split=True)
    assert TreeRun(t, hooks, tmp_path / "state").run().status == "done"
    assert (t.start_tree, no_disk.asked) == ("", [])


def test_a_cancel_during_the_proof_resumes_at_the_project_check_with_the_same_start(tmp_path):
    cancel = threading.Event()
    fake = Proof(lambda: (cancel.set(), "unknown")[1])
    t = new_tree("goal", tmp_path, "pytest -q")
    TreeRun(t, fake.hooks(), tmp_path / "state", cancel_event=cancel).run()
    assert (t.status, t.phase, t.reason, t.root.status) == ("cancelled", "root_check", "cancelled", "done")
    again = Proof("proven")
    again.snapshots = 50
    t2 = _resume(t, again, tmp_path)
    assert (t2.status, again.calls, again.check_runs) == ("done", [], ["pytest -q"])
    assert again.asked == [("tree1", "pytest -q")]


def test_ctrl_c_that_ends_the_proofs_git_command_first_is_a_cancel(tmp_path):
    cancel = threading.Event()
    fake = Proof(lambda: (threading.Timer(0.1, cancel.set).start(), "unknown")[1])
    t = new_tree("goal", tmp_path, "pytest -q")
    TreeRun(t, fake.hooks(), tmp_path / "state", cancel_event=cancel).run()
    assert (t.status, t.phase) == ("cancelled", "root_check")


def test_a_tree_saved_before_proofs_ends_as_it_did(tmp_path):
    cancel = threading.Event()
    first = Fake(leaf_ok=lambda node, n: cancel.set())
    t = new_tree("goal", tmp_path, "pytest -q")
    TreeRun(t, first.hooks(), tmp_path / "state", cancel_event=cancel).run()
    d = json.loads(T.tree_file(tmp_path / "state", t.id).read_text())
    del d["start_tree"], d["proof"]
    T.tree_file(tmp_path / "state", t.id).write_text(json.dumps(d))
    fake = Proof()  # the direct attempt had begun: a snapshot now would not be the start
    t2 = _resume(t, fake, tmp_path)
    assert (t2.status, t2.reason, t2.start_tree, fake.asked) == ("done", "root check passed: pytest -q", "", [])


def test_each_repair_has_its_own_entry_in_the_roster(tmp_path):
    q: queue.Queue = queue.Queue()
    fake = Fake(planner=[plan(leaf("a"))], checks={LONG_CHECK: [False]})
    t = new_tree("goal", tmp_path, LONG_CHECK, force_split=True)
    TreeRun(t, fake.hooks(), tmp_path / "state", on_event=T.task_event_bridge(q, "p::c")).run()
    goals = {e.goal for e in (q.get_nowait() for _ in range(q.qsize())) if "project check" in e.goal}
    assert len(goals) == 2 and all(any(i in g for g in goals) for i in ("fix1", "fix2"))


@pytest.mark.parametrize("setting, planned_on", [("haiku", "claude-haiku-5-5"), (None, None), ("sonnet", None), ("cli", None)])
def test_a_planner_on_haiku_is_named_in_full_so_that_plan_mode_does_not_swap_it(tmp_path, monkeypatch, setting, planned_on):
    monkeypatch.delenv("RAT_CLAUDE_DEFAULT_MODEL", raising=False)
    if setting:
        monkeypatch.setenv("RAT_CLAUDE_DEFAULT_MODEL", setting)
    seen = []

    class Engine:
        def execute_once(self, lane, prompt, run_dir, **kw):
            seen.append((lane, kw["mode"], kw.get("model")))
            raise RuntimeError("stop here")

    for lane, mode in (("claude", "plan"), ("claude", "build"), ("agy-cheap", "plan")):
        hooks = T.engine_hooks(Engine(), tmp_path, planner=lane, builder=lane, quota_floor=0)
        with pytest.raises(RuntimeError, match="stop here"):
            hooks.call("p", "planner" if mode == "plan" else "leaf", mode, {})
    assert seen == [("claude", "plan", planned_on), ("claude", "build", None), ("agy-cheap", "plan", None)]
