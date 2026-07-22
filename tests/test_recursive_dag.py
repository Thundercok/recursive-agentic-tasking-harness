"""Tests for DAG dependency scheduling in RecursiveSolver._split."""
from __future__ import annotations

import json

from rat.recursive import RecursiveSolver, Subtask, validate_subtask_dag


def test_out_of_order_dependencies_run_topologically():
    order: list[str] = []

    def decide(prompt: str) -> str:
        if "Task: root" in prompt:
            return json.dumps({
                "action": "split",
                "subtasks": [
                    {"goal": "build-api", "depends_on": ["define-schema"]},
                    {"goal": "define-schema"},
                ],
            })
        return json.dumps({"action": "do"})

    def run(goal: str, _ctx: str):
        order.append(goal)
        return True, f"done {goal}"

    root = RecursiveSolver(decide, run).solve("root")
    assert root.status == "done"
    assert order == ["define-schema", "build-api"]


def test_diamond_dependency_runs_after_both_parents():
    order: list[str] = []

    def decide(prompt: str) -> str:
        if "Task: root" in prompt:
            return json.dumps({
                "action": "split",
                "subtasks": [
                    {"goal": "ship", "depends_on": ["backend", "frontend"]},
                    {"goal": "backend", "depends_on": ["spec"]},
                    {"goal": "frontend", "depends_on": ["spec"]},
                    {"goal": "spec"},
                ],
            })
        return json.dumps({"action": "do"})

    def run(goal: str, _ctx: str):
        order.append(goal)
        return True, "ok"

    root = RecursiveSolver(decide, run).solve("root")
    assert root.status == "done"
    assert order[0] == "spec"
    assert order[-1] == "ship"
    assert set(order[1:3]) == {"backend", "frontend"}


def test_dependency_cycle_fails_explicitly_and_skips_all():
    ran: list[str] = []

    def decide(prompt: str) -> str:
        if "Task: root" in prompt:
            return json.dumps({
                "action": "split",
                "subtasks": [
                    {"goal": "a", "depends_on": ["b"]},
                    {"goal": "b", "depends_on": ["a"]},
                ],
            })
        return json.dumps({"action": "do"})

    def run(goal: str, _ctx: str):
        ran.append(goal)
        return True, "ok"

    root = RecursiveSolver(decide, run).solve("root")
    assert root.status == "failed"
    assert root.failure_kind == "invalid_planner_output"
    assert "cycle" in root.result
    assert ran == []
    assert [c.status for c in root.children] == ["skipped", "skipped"]


def test_unknown_and_self_dependency_validation():
    assert "itself" in (validate_subtask_dag([Subtask(goal="a", depends_on=["a"])]) or "")
    assert "unknown dependency" in (validate_subtask_dag([Subtask(goal="a", depends_on=["ghost"])]) or "")
    assert validate_subtask_dag([Subtask(goal="a", depends_on=["done-step"])], done_goals={"DONE-STEP"}) is None


def test_replan_rebinds_dependents_to_replacement_tasks():
    order: list[str] = []

    def decide(prompt: str) -> str:
        if "failed" in prompt.lower() or "replan" in prompt.lower():
            return json.dumps({"action": "split", "subtasks": [{"goal": "prep-fix"}]})
        if "Task: root" in prompt:
            return json.dumps({
                "action": "split",
                "subtasks": [
                    {"goal": "prep"},
                    {"goal": "use-prep", "depends_on": ["prep"]},
                ],
            })
        return json.dumps({"action": "do"})

    def run(goal: str, _ctx: str):
        order.append(goal)
        if goal == "prep":
            return False, "boom"
        return True, "ok"

    root = RecursiveSolver(decide, run).solve("root")
    assert root.status == "done"
    assert order == ["prep", "prep-fix", "use-prep"]


def test_ready_disjoint_dag_nodes_run_in_parallel():
    import threading
    from rat.recursive import Limits

    barrier = threading.Barrier(2, timeout=2.0)

    def decide(prompt: str) -> str:
        if "Task: root" in prompt:
            return json.dumps({
                "action": "split",
                "subtasks": [
                    {"goal": "backend", "files": ["api.py"]},
                    {"goal": "frontend", "files": ["ui.py"]},
                ],
            })
        return json.dumps({"action": "do"})

    def run(goal: str, _ctx: str):
        barrier.wait()  # only passes if both run concurrently
        return True, f"ok {goal}"

    root = RecursiveSolver(decide, run, limits=Limits(max_parallel=2)).solve("root")
    assert root.status == "done"
    assert [c.goal for c in root.children] == ["backend", "frontend"]


def test_pick_ready_wave_gates_overlapping_and_undeclared_files_on_workdir():
    from rat.recursive import _pick_ready_wave

    q_overlap = [
        Subtask(goal="a", files=["shared.py"]),
        Subtask(goal="b", files=["shared.py"]),
        Subtask(goal="c", files=["other.py"]),
    ]
    assert _pick_ready_wave(q_overlap, set(), max_parallel=3, has_workdir=True) == [0, 2]

    q_undeclared = [Subtask(goal="a"), Subtask(goal="b")]
    assert _pick_ready_wave(q_undeclared, set(), max_parallel=2, has_workdir=True) == [0]
    assert _pick_ready_wave(q_undeclared, set(), max_parallel=2, has_workdir=False) == [0, 1]


def test_a_failed_sibling_keeps_the_one_that_succeeded_in_the_same_wave():
    """A fails and B succeeds in one parallel wave; C needs B. B stays done, A is replanned, and C runs."""
    from rat.recursive import Limits

    ran: list[str] = []

    def decide(prompt: str) -> str:
        if prompt.startswith("A sub-task of this task failed."):
            return json.dumps({"action": "split", "subtasks": [{"goal": "A-retry", "files": ["a2.py"]}]})
        if "Task: root" in prompt:
            return json.dumps({
                "action": "split",
                "subtasks": [
                    {"goal": "A", "files": ["a.py"]},
                    {"goal": "B", "files": ["b.py"]},
                    {"goal": "C", "files": ["c.py"], "depends_on": ["B"]},
                ],
            })
        return json.dumps({"action": "do"})

    def run(goal: str, _ctx: str):
        ran.append(goal)
        return (goal != "A"), f"result {goal}"

    root = RecursiveSolver(decide, run, limits=Limits(max_parallel=2)).solve("root")
    by_goal = {c.goal: c for c in root.children}
    assert by_goal["B"].status == "done"
    assert by_goal["A"].status == "failed" and by_goal["A"].replaced
    assert by_goal["A-retry"].status == "done" and by_goal["C"].status == "done"
    assert root.status == "done", root.result
    assert sorted(ran[:2]) == ["A", "B"] and ran.count("B") == 1


def test_two_failed_siblings_in_one_wave_are_each_replanned():
    from rat.recursive import Limits

    def decide(prompt: str) -> str:
        if prompt.startswith("A sub-task of this task failed."):
            failed = prompt.split("Failed sub-task: ", 1)[1].split("\n", 1)[0]
            return json.dumps({"action": "split", "subtasks": [{"goal": f"{failed}-retry"}]})
        if "Task: root" in prompt:
            return json.dumps({"action": "split", "subtasks": [
                {"goal": "A", "files": ["a.py"]}, {"goal": "B", "files": ["b.py"]}]})
        return json.dumps({"action": "do"})

    root = RecursiveSolver(decide, lambda g, _c: (g.endswith("-retry"), g),
                           limits=Limits(max_parallel=2, max_replans=2)).solve("root")
    assert root.status == "done", root.result
    assert sorted(c.goal for c in root.children if c.status == "done") == ["A-retry", "B-retry"]
