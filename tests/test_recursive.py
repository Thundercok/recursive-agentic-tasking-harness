from rat.recursive import Limits, RecursiveSolver, parse_decision


def _planner(tree):
    """tree: goal -> list of subtasks; goals not in it are leaves."""
    def decide(prompt):
        goal = prompt.split("Task: ", 1)[1].splitlines()[0]
        subs = tree.get(goal)
        return '{"action": "split", "subtasks": %s}' % str(subs).replace("'", '"') if subs else '{"action": "do"}'
    return decide


def test_parse_decision_defaults_to_do():
    assert parse_decision("nonsense")["action"] == "do"
    assert parse_decision('x {"action": "split", "subtasks": ["a"]} y')["action"] == "split"


def test_recurses_two_levels_and_passes_sibling_context():
    seen = []
    tree = {"root": ["A", "B"], "A": ["A1", "A2"]}
    solver = RecursiveSolver(_planner(tree), lambda g, c: (seen.append((g, c)) or True, f"did {g}"))
    root = solver.solve("root")
    assert root.status == "done"
    assert [n.goal for n in root.walk()] == ["root", "A", "A1", "A2", "B"]
    assert [g for g, _ in seen] == ["A1", "A2", "B"]
    assert "A1" in dict(seen)["A2"]          # later sibling sees the earlier result
    assert "did A1" in dict(seen)["A2"]


def test_depth_limit_forces_leaf():
    tree = {"r": ["a"], "a": ["b"], "b": ["c"]}
    ran = []
    solver = RecursiveSolver(_planner(tree), lambda g, c: (ran.append(g) or True, ""), Limits(max_depth=1))
    solver.solve("r")
    assert ran == ["a"]


def test_node_budget_skips_rest():
    tree = {"r": ["a", "b", "c", "d"]}
    solver = RecursiveSolver(_planner(tree), lambda g, c: (True, ""), Limits(max_nodes=3))
    root = solver.solve("r")
    assert root.status == "failed"
    assert solver.nodes == 3


def test_failure_replans_once_then_succeeds():
    calls = {"n": 0}

    def decide(prompt):
        if "A sub-task of this task failed" in prompt:
            return '{"action": "split", "subtasks": ["fix"]}'
        if "Task: r" in prompt:
            return '{"action": "split", "subtasks": ["bad", "after"]}'
        return '{"action": "do"}'

    def run(goal, ctx):
        calls["n"] += 1
        return goal != "bad", goal

    root = RecursiveSolver(decide, run).solve("r")
    assert root.status == "done"
    assert [c.goal for c in root.children] == ["bad", "fix", "after"]


def test_failure_without_replan_budget_fails_parent():
    solver = RecursiveSolver(_planner({"r": ["x"]}), lambda g, c: (False, "boom"), Limits(max_replans=0))
    root = solver.solve("r")
    assert root.status == "failed" and "boom" in root.result


def _decide_with_replan(tree, replan):
    plan = _planner(tree)

    def decide(prompt):
        if "A sub-task of this task failed" in prompt:
            return '{"action": "split", "subtasks": %s}' % str(replan).replace("'", '"')
        return plan(prompt)
    return decide


def test_replan_subtask_can_split_again():
    # "bad" fails; the replan offers "fix", which itself splits into two leaves (a deeper tree than the plan)
    decide = _decide_with_replan({"r": ["bad"], "fix": ["f1", "f2"]}, ["fix"])
    ran = []
    root = RecursiveSolver(decide, lambda g, c: (ran.append(g) or g != "bad", g)).solve("r")
    assert root.status == "done"
    assert ran == ["bad", "f1", "f2"]
    assert [(n.goal, n.depth) for n in root.walk()] == [("r", 0), ("bad", 1), ("fix", 1), ("f1", 2), ("f2", 2)]


def test_nested_failure_fails_every_ancestor_when_replans_run_out():
    # leaf "x" under "a" under "r" fails; "a" replans once to "x" again (still fails), so a then r fail
    decide = _decide_with_replan({"r": ["a"], "a": ["x"]}, ["x"])
    root = RecursiveSolver(decide, lambda g, c: (False, "boom")).solve("r")
    a = root.children[0]
    assert a.replans == 1 and a.status == "failed"
    assert root.status == "failed" and "boom" in root.result
    assert [c.goal for c in a.children] == ["x", "x"]


def test_replan_is_capped_and_told_its_size():
    seen = {}

    def decide(prompt):
        if "A sub-task of this task failed" in prompt:
            seen["prompt"] = prompt
            return '{"action": "split", "subtasks": ["a", "b", "c", "d"]}'
        if "Task: r" in prompt:
            return '{"action": "split", "subtasks": ["bad"]}'
        return '{"action": "do"}'

    root = RecursiveSolver(decide, lambda g, c: (g != "bad", g)).solve("r")
    assert "at most 2" in seen["prompt"]
    assert [c.goal for c in root.children] == ["bad", "a", "b"]


def test_replan_never_exceeds_remaining_node_budget():
    def decide(prompt):
        if "A sub-task of this task failed" in prompt:
            assert "at most 1" in prompt
            return '{"action": "split", "subtasks": ["a", "b"]}'
        if "Task: r" in prompt:
            return '{"action": "split", "subtasks": ["bad"]}'
        return '{"action": "do"}'

    root = RecursiveSolver(decide, lambda g, c: (g != "bad", g), Limits(max_nodes=3)).solve("r")
    assert [c.goal for c in root.children] == ["bad", "a"]


def test_parse_decision_takes_first_valid_object_not_greedy_span() -> None:
    from rat.recursive import parse_decision
    text = 'Plan: {"action": "split", "subtasks": ["a", "b"]} (note: {not json})'
    assert parse_decision(text) == {"action": "split", "subtasks": ["a", "b"]}
    assert parse_decision('{"x": 1} then {"action": "give_up"}') == {"action": "give_up"}
    assert parse_decision("no json") == {"action": "do"}
