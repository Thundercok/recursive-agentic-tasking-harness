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

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", call_meta=None):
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

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", call_meta=None):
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

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", call_meta=None):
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



def test_task_budget_counts_calls_even_when_usage_is_unknown():
    budget = TaskBudget()
    budget.charge_plan(None)
    budget.charge_exec(120)
    assert budget.planned_calls == 1
    assert budget.executed_calls == 1
    assert budget.unmetered_calls == 1


def test_engine_callbacks_tag_planner_and_leaf_calls(tmp_path):
    calls = []

    class _FakeEngine:
        def choose_agent(self, prompt="", runtimes=None, preferred=None):
            return SimpleNamespace(agent="claude")

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", call_meta=None):
            calls.append((mode, call_meta))
            return SimpleNamespace(
                response_text='{"action": "do"}',
                check=None,
                result=SimpleNamespace(exit_code=0, tokens=10),
                verdict=SimpleNamespace(status="verified"),
            )

    budget = TaskBudget()
    decide, run = engine_callbacks(
        _FakeEngine(), tmp_path, planner="claude", budget=budget,
        turn_id="tree-test", chat_key="project:chat",
    )
    decide("plan task")
    run("leaf", "")
    assert calls == [
        ("plan", {"turn_id": "tree-test", "chat_key": "project:chat", "role": "tree_plan",
                  "route_reason": "recursive task planner"}),
        ("build", {"turn_id": "tree-test", "chat_key": "project:chat", "role": "tree_exec",
                   "route_reason": "recursive leaf execution"}),
    ]
    assert budget.planned_calls == budget.executed_calls == 1
