from types import SimpleNamespace

from rat.recursive import Limits, RecursiveSolver, TaskBudget, engine_callbacks


def test_task_budget_unlimited_records_spend_without_exhausting():
    b = TaskBudget()
    b.charge_plan(100)
    b.charge_exec(250)
    assert b.spent_tokens == 350
    assert b.remaining_tokens is None
    assert not b.exhausted


def test_task_budget_exhausts_at_cap_and_ignores_negative_charges():
    b = TaskBudget(cap_tokens=300)
    b.charge_plan(-5)
    b.charge_plan(None)
    assert b.spent_tokens == 0
    b.charge_plan(120)
    b.charge_exec(180)
    assert b.remaining_tokens == 0
    assert b.exhausted


def test_solver_skips_remaining_tasks_once_budget_is_spent():
    budget = TaskBudget(cap_tokens=10)
    ran = []

    def decide(prompt):
        return '{"action": "split", "subtasks": ["a", "b"]}' if "Task: root" in prompt else '{"action": "do"}'

    def run(goal, context):
        ran.append(goal)
        budget.charge_exec(10)  # the first leaf uses the whole budget
        return True, ""

    root = RecursiveSolver(decide, run, Limits(max_replans=0), budget=budget).solve("root")
    assert ran == ["a"]
    assert [c.status for c in root.children] == ["done", "skipped"]
    assert root.children[1].result == "token budget used up"
    assert root.status == "failed"


def test_solver_without_budget_is_unchanged():
    ran = []
    root = RecursiveSolver(lambda p: '{"action": "do"}', lambda g, c: (ran.append(g) or True, ""),
                           budget=None).solve("only")
    assert root.status == "done"
    assert ran == ["only"]


def test_engine_callbacks_charges_plan_and_exec_tokens(tmp_path):
    calls = []

    class _FakeEngine:
        def choose_agent(self, prompt="", runtimes=None, preferred=None):
            return SimpleNamespace(agent="claude")

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", **_kw):
            calls.append(mode)
            tokens = 40 if mode == "plan" else 75
            return SimpleNamespace(
                response_text='{"action": "do"}',
                check=None,
                result=SimpleNamespace(exit_code=0, tokens=tokens),
                verdict=SimpleNamespace(status="verified"),
            )

    budget = TaskBudget(cap_tokens=1000)
    decide, run = engine_callbacks(_FakeEngine(), tmp_path, planner="claude", budget=budget)
    decide("plan task")
    run("leaf", "")
    assert calls == ["plan", "build"]
    assert budget.planned_tokens == 40
    assert budget.executed_tokens == 75
    assert budget.remaining_tokens == 885


def test_engine_callbacks_without_budget_or_token_field_still_runs(tmp_path):
    class _FakeEngine:
        def choose_agent(self, prompt="", runtimes=None, preferred=None):
            return SimpleNamespace(agent="claude")

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", **_kw):
            return SimpleNamespace(
                response_text="ok",
                check=None,
                result=SimpleNamespace(exit_code=0),
                verdict=SimpleNamespace(status="verified"),
            )

    decide, run = engine_callbacks(_FakeEngine(), tmp_path, planner="claude")
    assert decide("p") == "ok"
    assert run("leaf", "") == (True, "ok")


def test_unknown_usage_is_counted_unmetered_not_free():
    budget = TaskBudget(cap_tokens=100)
    budget.charge_plan(None)
    budget.charge_exec(None)
    assert budget.spent_tokens == 0
    assert budget.unmetered_calls == 2
    assert not budget.exhausted


def test_partial_usage_charges_known_tokens_and_flags_the_rest():
    budget = TaskBudget()
    budget.charge_exec(120, unmetered=2)
    assert budget.executed_tokens == 120
    assert budget.unmetered_calls == 2


def test_engine_callbacks_prefers_total_tokens_and_flags_unmetered(tmp_path):
    from types import SimpleNamespace

    class _FakeEngine:
        def choose_agent(self, prompt="", runtimes=None, preferred=None):
            return SimpleNamespace(agent="claude")

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", **_kw):
            if mode == "plan":  # run total 500, last call 200: the total is charged
                result = SimpleNamespace(exit_code=0, tokens=200, total_tokens=500, unmetered_calls=0)
            else:  # no usage reported at all
                result = SimpleNamespace(exit_code=0, tokens=None, total_tokens=None, unmetered_calls=0)
            return SimpleNamespace(
                response_text='{"action": "do"}', check=None, result=result,
                verdict=SimpleNamespace(status="verified"),
            )

    budget = TaskBudget(cap_tokens=1000)
    decide, run = engine_callbacks(_FakeEngine(), tmp_path, planner="claude", budget=budget)
    decide("plan task")
    run("leaf", "")
    assert budget.planned_tokens == 500
    assert budget.executed_tokens == 0
    assert budget.unmetered_calls == 1


def test_planning_exhausting_budget_skips_execution():
    budget = TaskBudget(cap_tokens=10)
    decides, runs = [], []

    def decide(prompt):
        decides.append(prompt)
        budget.charge_plan(10)
        return '{"action": "do"}'

    def run(goal, context):
        runs.append(goal)
        return True, "should not run"

    root = RecursiveSolver(decide, run, Limits(max_replans=1), budget=budget).solve("root")
    assert len(decides) == 1
    assert runs == []
    assert root.status == "skipped"
    assert root.result == "token budget used up"


def test_replan_not_called_after_failed_child_exhausts_budget():
    budget = TaskBudget(cap_tokens=10)
    decides, runs = [], []

    def decide(prompt):
        decides.append(prompt)
        if "Task: root" in prompt:
            return '{"action": "split", "subtasks": ["a", "b"]}'
        if "A sub-task of this task failed" in prompt:
            return '{"action": "split", "subtasks": ["fix"]}'
        return '{"action": "do"}'

    def run(goal, context):
        runs.append(goal)
        budget.charge_exec(10)
        return False, "boom"

    root = RecursiveSolver(decide, run, Limits(max_replans=1), budget=budget).solve("root")
    assert runs == ["a"]
    assert not any("A sub-task of this task failed" in p for p in decides)
    assert root.replans == 0
    assert root.status == "failed"
    assert "token budget used up" in root.result


def test_unknown_usage_stops_further_calls_when_capped():
    budget = TaskBudget(cap_tokens=100)
    decides, runs = [], []

    def decide(prompt):
        decides.append(prompt)
        budget.charge_plan(None)
        return '{"action": "do"}'

    def run(goal, context):
        runs.append(goal)
        return True, "should not run"

    root = RecursiveSolver(decide, run, Limits(max_replans=1), budget=budget).solve("root")
    assert len(decides) == 1
    assert runs == []
    assert root.status == "skipped"
    assert root.result == "token budget unknown"
    assert budget.stop_reason == "token budget unknown"
    assert not budget.can_continue


def test_nested_planning_execution_and_recovery_cannot_bypass_budget():
    budget = TaskBudget(cap_tokens=10)
    calls = []

    def decide(prompt):
        calls.append(("decide", prompt.splitlines()[0]))
        if "Task: root" in prompt:
            return '{"action": "split", "subtasks": ["branch", "sibling"]}'
        if "Task: branch" in prompt:
            return '{"action": "split", "subtasks": ["leaf1", "leaf2"]}'
        if "Task: leaf1" in prompt:
            budget.charge_plan(10)
            return '{"action": "do"}'
        return '{"action": "do"}'

    def run(goal, context):
        calls.append(("run", goal))
        return True, "should not run"

    root = RecursiveSolver(decide, run, Limits(max_depth=3, max_replans=2), budget=budget).solve("root")
    assert [c for c in calls if c[0] == "run"] == []
    assert not any("A sub-task of this task failed" in p for k, p in calls if k == "decide")
    assert root.status == "failed"
    assert [c.goal for c in root.children] == ["branch", "sibling"]
    assert root.children[0].status == "failed"
    assert root.children[1].status == "skipped"
    assert "token budget used up" in root.children[1].result
    assert [c.goal for c in root.children[0].children] == ["leaf1", "leaf2"]
    assert root.children[0].children[0].status == "skipped"
    assert root.children[0].children[0].result == "token budget used up"
    assert root.children[0].children[1].status == "skipped"
    assert "token budget used up" in root.children[0].children[1].result


def test_direct_boundary_calls_respect_exhausted_budget():
    budget = TaskBudget(cap_tokens=10)
    budget.charge_plan(10)
    decides, runs = [], []
    solver = RecursiveSolver(
        lambda p: (decides.append(p) or '{"action": "split", "subtasks": ["x"]}'),
        lambda g, c: (runs.append(g) or True, "ok"),
        budget=budget,
    )
    from rat.recursive import TaskNode

    node = TaskNode(goal="g")
    assert solver._plan(node, "") == []
    solver._do(node, "")
    assert node.status == "skipped"
    assert node.result == "token budget used up"
    assert solver._replan(node, TaskNode(goal="f"), ["q"]) == []
    assert decides == []
    assert runs == []

