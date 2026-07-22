import threading

from rat.recursive import RecursiveSolver, TaskBudget, classify_decision


def test_classify_decision_distinguishes_all_shapes():
    assert classify_decision('{"action": "do", "why": "small"}').kind == "valid_do"
    pd_split = classify_decision('{"action": "split", "subtasks": ["a", "b"]}')
    assert pd_split.kind == "valid_split"
    assert [s.goal for s in pd_split.subtasks] == ["a", "b"]

    assert classify_decision('{"action": "give_up"}', allow_give_up=True).kind == "valid_give_up"
    assert classify_decision('{"action": "give_up"}', allow_give_up=False).kind == "invalid_output"

    assert classify_decision('{"action": "unknown"}').kind == "invalid_output"
    assert classify_decision('{"foo": "bar"}').kind == "invalid_output"
    assert classify_decision('{"action": "split", "subtasks": []}').kind == "invalid_output"
    assert classify_decision('{"action": "split", "subtasks": ["root"]}', goal="root").kind == "invalid_output"

    assert classify_decision("").kind == "parse_failure"
    assert classify_decision("not json at all").kind == "parse_failure"
    assert classify_decision('{"action": "do"').kind == "parse_failure"


def test_solver_records_valid_do_and_valid_split():
    def decide(prompt):
        if "Task: root" in prompt:
            return '{"action": "split", "subtasks": ["leaf"]}'
        return '{"action": "do"}'

    root = RecursiveSolver(decide, lambda g, c: (True, "ok")).solve("root")
    assert root.plan_kind == "valid_split"
    assert root.status == "done"
    assert root.children[0].plan_kind == "valid_do"
    assert root.children[0].status == "done"


def test_solver_never_runs_leaf_on_invalid_output_or_parse_failure():
    for raw, expected_plan, expected_fail in [
        ('{"action": "fly"}', "invalid_output", "invalid_planner_output"),
        ('{"action": "split", "subtasks": []}', "invalid_output", "invalid_planner_output"),
        ('{"action": "give_up"}', "invalid_output", "invalid_planner_output"),
        ("broken {json", "parse_failure", "planner_parse_failure"),
        ("", "parse_failure", "planner_parse_failure"),
    ]:
        ran = []
        node = RecursiveSolver(lambda _p, r=raw: r, lambda g, c, out=ran: (out.append(g) or True, "ok")).solve("root")
        assert ran == []
        assert node.status == "failed"
        assert node.plan_kind == expected_plan
        assert node.failure_kind == expected_fail


def test_solver_records_budget_exhausted_and_cancelled_plan_kinds():
    budget = TaskBudget(cap_tokens=10)
    budget.charge_plan(10)
    n_budget = RecursiveSolver(lambda _p: '{"action": "do"}', lambda g, c: (True, "ok"), budget=budget).solve("root")
    assert n_budget.plan_kind == "budget_exhausted"
    assert n_budget.status == "skipped"

    cancel = threading.Event()
    cancel.set()
    n_cancel = RecursiveSolver(lambda _p: '{"action": "do"}', lambda g, c: (True, "ok"), cancel_event=cancel).solve("root")
    assert n_cancel.plan_kind == "cancelled"
    assert n_cancel.status == "skipped"


def test_solver_records_budget_exhausted_after_plan_call():
    budget = TaskBudget(cap_tokens=10)

    def decide(_p):
        budget.charge_plan(10)
        return "not json"

    ran = []
    node = RecursiveSolver(decide, lambda g, c: (ran.append(g) or True, "ok"), budget=budget).solve("root")
    assert ran == []
    assert node.plan_kind == "budget_exhausted"
    assert node.status == "skipped"
