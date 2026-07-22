from rat.recursive import Limits, RecursiveSolver, parse_decision


def _planner(tree):
    """tree: goal -> list of subtasks; goals not in it are leaves."""
    def decide(prompt):
        goal = prompt.split("Task: ", 1)[1].splitlines()[0]
        subs = tree.get(goal)
        return '{"action": "split", "subtasks": %s}' % str(subs).replace("'", '"') if subs else '{"action": "do"}'
    return decide


def test_parse_decision_rejects_malformed_output():
    assert parse_decision("nonsense") == {}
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
    assert parse_decision("no json") == {}


def test_replaced_step_is_marked_and_why_is_kept():
    from rat.recursive import RecursiveSolver

    replies = iter([
        '{"action":"split","why":"two parts","subtasks":["a","b"]}',
        '{"action":"do","why":"tiny"}',
        '{"action":"do"}',
        '{"action":"split","subtasks":["b2"]}',
        '{"action":"do"}',
    ])
    solver = RecursiveSolver(lambda p: next(replies), lambda g, c: (g != "b", g))
    root = solver.solve("root")
    assert root.status == "done" and root.why == "two parts"
    assert [c.replaced for c in root.children] == [False, True, False]
    assert root.children[0].why == "tiny"
    assert "[replaced]" in root.render() and "[FAIL]" not in root.render()


def test_unparseable_planner_answer_fails_instead_of_running():
    from rat.recursive import RecursiveSolver

    ran = []
    solver = RecursiveSolver(lambda p: "I think maybe", lambda g, c: (ran.append(g) or True, "ok"))
    node = solver.solve("x")
    assert ran == []
    assert node.status == "failed"
    assert node.plan_kind == "parse_failure"
    assert node.failure_kind == "planner_parse_failure"


def test_engine_callbacks_defaults_planner_to_agy_cheap(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from rat.recursive import engine_callbacks

    calls = []

    class _FakeEngine:
        def probe_runtimes(self):
            return (SimpleNamespace(name="agy-gemini", available=True, healthy=True),)

        def choose_agent(self, prompt="", runtimes=None):
            return SimpleNamespace(agent="agy-gemini")

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", **_kw):
            calls.append((lane, mode))
            return SimpleNamespace(
                response_text='{"action": "do"}',
                check=None,
                result=SimpleNamespace(exit_code=0),
                verdict=SimpleNamespace(status="verified"),
            )

    monkeypatch.setattr("rat.recursive.shutil.which", lambda name: "/usr/local/bin/agy" if name == "agy" else None)
    decide, run = engine_callbacks(_FakeEngine(), tmp_path)
    assert decide("plan task") == '{"action": "do"}'
    assert run("do leaf", "") == (True, '{"action": "do"}')
    assert calls == [("agy-cheap", "plan"), ("agy-gemini", "build")]


def test_engine_callbacks_planner_falls_back_when_agy_missing_or_unhealthy(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from rat.recursive import engine_callbacks

    calls = []

    class _FakeEngine:
        def __init__(self, healthy: bool):
            self._healthy = healthy

        def probe_runtimes(self):
            return (
                SimpleNamespace(name="agy-gemini", available=True, healthy=self._healthy),
                SimpleNamespace(name="claude", available=True, healthy=True),
            )

        def choose_agent(self, prompt="", runtimes=None):
            return SimpleNamespace(agent="claude")

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", **_kw):
            calls.append((lane, mode))
            return SimpleNamespace(response_text='{"action": "do"}')

    monkeypatch.setattr("rat.recursive.shutil.which", lambda name: None)
    decide, _ = engine_callbacks(_FakeEngine(healthy=True), tmp_path)
    decide("no agy")

    monkeypatch.setattr("rat.recursive.shutil.which", lambda name: "/usr/local/bin/agy")
    decide2, _ = engine_callbacks(_FakeEngine(healthy=False), tmp_path)
    decide2("unhealthy agy")

    decide3, _ = engine_callbacks(_FakeEngine(healthy=True), tmp_path, planner="claude")
    decide3("explicit planner")

    assert calls == [("claude", "plan"), ("claude", "plan"), ("claude", "plan")]


def test_structured_subtasks_scope_context_and_files():
    seen = {}

    def decide(prompt):
        if "Task: root" in prompt:
            return (
                '{"action":"split","why":"disjoint files","subtasks":['
                '{"goal":"edit a","files":["./rat/a.py"],"context":"only A facts"},'
                '{"goal":"edit b","files":["rat/b.py"]}'
                ']}'
            )
        return '{"action":"do"}'

    def run(goal, ctx):
        seen[goal] = ctx
        return True, f"done {goal}"

    parent_ctx = "note about rat/a.py\nnote about rat/b.py\nunrelated giant line"
    root = RecursiveSolver(decide, run).solve("root", context=parent_ctx)
    assert root.status == "done"
    assert "only A facts" in seen["edit a"]
    assert "unrelated giant line" not in seen["edit a"]
    assert "Scoped files: rat/a.py" in seen["edit a"]
    assert "note about rat/b.py" in seen["edit b"]
    assert "unrelated giant line" not in seen["edit b"]
    assert root.children[0].files == ["rat/a.py"]


def test_guardrails_dedup_siblings_and_drop_self_loop():
    def decide(prompt):
        if "Task: root" in prompt:
            return (
                '{"action":"split","subtasks":['
                '"root",'
                '{"goal":"Step One","files":["a.py"]},'
                '{"goal":"step one","files":["a.py"]},'
                '{"goal":"Step Two","files":["b.py"]}'
                ']}'
            )
        return '{"action":"do"}'

    root = RecursiveSolver(decide, lambda g, c: (True, "ok")).solve("root")
    assert [c.goal for c in root.children] == ["Step One", "Step Two"]


def test_low_token_budget_refuses_split():
    from rat.recursive import TaskBudget

    seen_prompts = []
    budget = TaskBudget(cap_tokens=100)
    budget.charge_plan(85)  # 15% remaining -> warn AND refuse split

    def decide(prompt):
        seen_prompts.append(prompt)
        return '{"action":"split","subtasks":["Step One","Step Two"]}'

    root = RecursiveSolver(decide, lambda g, c: (True, "ok"), budget=budget).solve("root")
    assert "Less than 20% of the token budget remains" in seen_prompts[0]
    assert root.children == []
    assert root.status == "done"
    assert "split refused" in root.why


def test_sibling_file_conflict_event_and_child_warning():
    events = []
    seen = {}

    def decide(prompt):
        if "Task: root" in prompt:
            return (
                '{"action":"split","subtasks":['
                '{"goal":"first","files":["rat/shared.py"]},'
                '{"goal":"second","files":["rat/shared.py"]}'
                ']}'
            )
        return '{"action":"do"}'

    def run(goal, ctx):
        seen[goal] = ctx
        return True, "edited"

    root = RecursiveSolver(decide, run, on_event=lambda kind, n: events.append(kind)).solve("root")
    assert root.status == "done"
    assert "conflict" in events
    assert root.conflicts and "rat/shared.py" in root.conflicts[0]
    assert "Conflict note: earlier sibling also touched rat/shared.py" in seen["second"]


def test_child_context_caps_siblings_and_length():
    seen = {}

    def decide(prompt):
        if "Task: root" in prompt:
            return '{"action":"split","subtasks":["s1","s2","s3","s4"]}'
        return '{"action":"do"}'

    def run(goal, ctx):
        seen[goal] = ctx
        return True, "x" * 500

    RecursiveSolver(decide, run).solve("root", context="y" * 2000)
    assert len(seen["s4"]) <= 1600
    assert "s1" not in seen["s4"]
    assert "s2" in seen["s4"] and "s3" in seen["s4"]


def test_real_git_diff_catches_undeclared_sibling_conflict(tmp_path):
    import subprocess

    subprocess.run(["git", "init"], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=tmp_path, check=True)
    target = tmp_path / "shared.py"
    target.write_text("x = 1\n", encoding="utf-8")
    subprocess.run(["git", "add", "shared.py"], cwd=tmp_path, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=tmp_path, check=True, capture_output=True)

    events = []

    def decide(prompt):
        if "Task: root" in prompt:
            return (
                '{"action":"split","subtasks":['
                '{"goal":"first"},'
                '{"goal":"second"}'
                ']}'
            )
        return '{"action":"do"}'

    def run(goal, ctx):
        # Neither subtask declared shared.py, yet both edit it.
        if goal == "first":
            target.write_text("x = 2\n", encoding="utf-8")
        else:
            target.write_text("x = 3\n", encoding="utf-8")
        return True, f"edited for {goal}"

    root = RecursiveSolver(
        decide, run, on_event=lambda kind, n: events.append(kind), workdir=tmp_path
    ).solve("root")
    assert root.children[0].touched_files == ["shared.py"]
    assert root.children[1].touched_files == ["shared.py"]
    assert root.touched_files == ["shared.py"]
    assert "conflict" in events
    assert any("actually edited" in c and "shared.py" in c for c in root.conflicts)


def test_depends_on_keeps_earlier_sibling_in_child_context():
    seen = {}

    def decide(prompt):
        if "Task: root" in prompt:
            return (
                '{"action":"split","subtasks":['
                '{"goal":"s1 schema"},'
                '{"goal":"s2 ui"},'
                '{"goal":"s3 docs"},'
                '{"goal":"s4 migration","depends_on":["s1 schema"]}'
                ']}'
            )
        return '{"action":"do"}'

    def run(goal, ctx):
        seen[goal] = ctx
        return True, f"result of {goal}"

    RecursiveSolver(decide, run).solve("root")
    assert "result of s1 schema" in seen["s4 migration"]
    assert "result of s3 docs" in seen["s4 migration"]
    assert "result of s2 ui" not in seen["s4 migration"]


def test_context_slicing_preserves_shared_constraints():
    seen = {}
    parent_ctx = "\n".join([
        "note about rat/a.py",
        "Constraint: never edit migrations directly",
        "- Always keep public API signatures stable",
        "unrelated giant line " + ("z" * 300),
        "note about rat/b.py",
    ])

    def decide(prompt):
        if "Task: root" in prompt:
            return (
                '{"action":"split","subtasks":['
                '{"goal":"edit a","files":["rat/a.py"]},'
                '{"goal":"edit b","files":["rat/b.py"]}'
                ']}'
            )
        return '{"action":"do"}'

    def run(goal, ctx):
        seen[goal] = ctx
        return True, "ok"

    RecursiveSolver(decide, run).solve("root", context=parent_ctx)
    assert "note about rat/a.py" in seen["edit a"]
    assert "Constraint: never edit migrations directly" in seen["edit a"]
    assert "Always keep public API signatures stable" in seen["edit a"]
    assert "unrelated giant line" not in seen["edit a"]
    assert "note about rat/b.py" in seen["edit b"]
    assert "Constraint: never edit migrations directly" in seen["edit b"]


def _verify_test_engine(tmp_path, *, exit_code=0, diff="diff --git a/x.py b/x.py\n+ok\n", verdict_status="verified",
                        unsupported_claims=()):
    from types import SimpleNamespace
    from rat.adapters.base import AgentResult
    from rat.config import WakeupConfig
    from rat.outcomes import TurnOutcome
    from rat.store import WorkspaceStore
    from rat.verifier import VerificationReport

    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))

    class _Eng:
        def __init__(self):
            self.store = store
            self.cfg = SimpleNamespace(default_timeout=30.0)
            self.calls = []

        def choose_agent(self, prompt="", runtimes=None):
            return SimpleNamespace(agent="claude")

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", **_kw):
            self.calls.append((lane, mode))
            res = AgentResult(stdout="ok", stderr="", exit_code=exit_code, diff=diff, agent_name=lane)
            verdict = VerificationReport(
                status=verdict_status,
                unsupported_claims=list(unsupported_claims),
                exit_code=exit_code,
            )
            return TurnOutcome("t1", res, verdict, tmp_path / "raw", "agent reply")

    return _Eng(), store


def test_recursive_leaf_failing_project_check_marks_node_failed(tmp_path, monkeypatch):
    from rat.recursive import engine_callbacks

    eng, store = _verify_test_engine(tmp_path, exit_code=0, diff="diff --git a/x.py b/x.py\n+1\n")
    store.set_check_cmd(tmp_path, "exit 1")

    verify_calls = []
    from rat import recursive as rec_mod
    real_verify = rec_mod.verify_outcome

    def spy(*args, **kwargs):
        verify_calls.append((args, kwargs))
        return real_verify(*args, **kwargs)

    monkeypatch.setattr(rec_mod, "verify_outcome", spy)

    _, run = engine_callbacks(eng, tmp_path, builder="claude")
    root = RecursiveSolver(lambda p: '{"action":"do"}', run).solve("update x")

    assert root.status == "failed"
    assert root.failure_kind == "check_failed"
    assert "project check failed" in root.result
    assert len(verify_calls) == 1
    assert verify_calls[0][1]["snapshot_before"] is None


def test_recursive_leaf_rejected_verification_marks_node_failed(tmp_path):
    from rat.recursive import engine_callbacks

    eng, _ = _verify_test_engine(
        tmp_path,
        exit_code=0,
        diff="diff --git a/x.py b/x.py\n+1\n",
        verdict_status="rejected",
        unsupported_claims=["test_claim_contradicted: tests pass"],
    )
    _, run = engine_callbacks(eng, tmp_path, builder="claude")
    root = RecursiveSolver(lambda p: '{"action":"do"}', run).solve("update x")

    assert root.status == "failed"
    assert root.failure_kind == "verification_rejected"
    assert "rejected" in root.result


def test_recursive_leaf_execution_failure_is_distinguished(tmp_path):
    from rat.recursive import engine_callbacks

    eng, store = _verify_test_engine(tmp_path, exit_code=2, diff="diff --git a/x.py b/x.py\n+1\n")
    store.set_check_cmd(tmp_path, "exit 1")
    _, run = engine_callbacks(eng, tmp_path, builder="claude")
    root = RecursiveSolver(lambda p: '{"action":"do"}', run).solve("update x")

    assert root.status == "failed"
    assert root.failure_kind == "execution_failed"
    assert "exit 2" in root.result


def test_recursive_leaf_passing_check_remains_successful(tmp_path):
    from rat.recursive import engine_callbacks

    eng, store = _verify_test_engine(tmp_path, exit_code=0, diff="diff --git a/x.py b/x.py\n+1\n")
    store.set_check_cmd(tmp_path, "true")
    _, run = engine_callbacks(eng, tmp_path, builder="claude")
    root = RecursiveSolver(lambda p: '{"action":"do"}', run).solve("update x")

    assert root.status == "done"
    assert root.failure_kind == ""
    assert root.result == "agent reply"
    last = store.load_last_check(tmp_path)
    assert last is not None and last["exit_code"] == 0 and not last["timed_out"]


def test_recursive_leaf_runs_hooks_and_fails_on_failed_hook(tmp_path, monkeypatch):
    from rat.hooks import HookResult
    from rat.recursive import engine_callbacks

    eng, _ = _verify_test_engine(tmp_path, exit_code=0, diff="diff --git a/x.py b/x.py\n+1\n")
    seen_hooks = []

    def fake_run_hooks(event, workdir, **kwargs):
        seen_hooks.append(event)
        if event == "on_turn_complete":
            return [HookResult(event="on_turn_complete", name="lint", cmd="ruff", exit_code=1, seconds=0.1, tail="lint error")]
        return []

    monkeypatch.setattr("rat.turn_verify.run_hooks", fake_run_hooks)

    _, run = engine_callbacks(eng, tmp_path, builder="claude")
    root = RecursiveSolver(lambda p: '{"action":"do"}', run).solve("update x")

    assert root.status == "failed"
    assert root.failure_kind == "verification_rejected"
    assert "hook `lint` failed" in root.result
    assert seen_hooks == ["on_turn_complete", "on_verify_fail"]


def test_first_child_failure_exhausted_replan_preserves_siblings_as_skipped():
    def decide(prompt):
        if "Task: root" in prompt:
            return '{"action": "split", "subtasks": ["first", "second", "third"]}'
        return '{"action": "do"}'

    ran = []
    root = RecursiveSolver(
        decide,
        lambda g, c: (ran.append(g) or False, "boom"),
        Limits(max_replans=0),
    ).solve("root")

    assert ran == ["first"]
    assert root.status == "failed"
    assert [c.goal for c in root.children] == ["first", "second", "third"]
    assert [c.status for c in root.children] == ["failed", "skipped", "skipped"]
    assert root.children[1].result.startswith("skipped: replan allowance exhausted")
    assert root.children[2].result.startswith("skipped: replan allowance exhausted")
    rendered = root.render()
    assert "[FAIL] first" in rendered
    assert "[skip] second" in rendered
    assert "[skip] third" in rendered


def test_budget_exhaustion_preserves_remaining_queued_siblings():
    from rat.recursive import TaskBudget

    budget = TaskBudget(cap_tokens=10)
    ran = []

    def decide(prompt):
        if "Task: root" in prompt:
            return '{"action": "split", "subtasks": ["a", "b", "c"]}'
        return '{"action": "do"}'

    def run(goal, ctx):
        ran.append(goal)
        budget.charge_exec(10)
        return False, "stopped"

    root = RecursiveSolver(decide, run, Limits(max_replans=1), budget=budget).solve("root")

    assert ran == ["a"]
    assert root.status == "failed"
    assert [c.goal for c in root.children] == ["a", "b", "c"]
    assert [c.status for c in root.children] == ["failed", "skipped", "skipped"]
    assert "token budget used up" in root.children[1].result
    assert "token budget used up" in root.children[2].result


def test_completed_children_stay_done_when_later_child_fails_and_give_up():
    def decide(prompt):
        if prompt.startswith("A sub-task of this task failed"):
            return '{"action": "give_up"}'
        if "Task: root" in prompt:
            return '{"action": "split", "subtasks": ["ok1", "bad", "later1", "later2"]}'
        return '{"action": "do"}'

    ran = []
    root = RecursiveSolver(
        decide,
        lambda g, c: (ran.append(g) or g != "bad", f"res:{g}"),
        Limits(max_replans=1),
    ).solve("root")

    assert ran == ["ok1", "bad"]
    assert root.status == "failed"
    assert [c.goal for c in root.children] == ["ok1", "bad", "later1", "later2"]
    assert [c.status for c in root.children] == ["done", "failed", "skipped", "skipped"]
    assert root.children[0].result == "res:ok1"
    assert root.children[1].replaced is False
    assert root.children[2].result.startswith("skipped: no recovery")
    assert root.children[3].result.startswith("skipped: no recovery")
    assert root.children[2].failure_kind == ""
    assert root.children[3].failure_kind == ""


def test_node_budget_skip_propagates_actual_reason_to_remaining_siblings():
    def decide(prompt):
        if "Task: root" in prompt:
            return '{"action": "split", "subtasks": ["first", "second", "third"]}'
        return '{"action": "do"}'

    ran = []
    root = RecursiveSolver(
        decide,
        lambda g, c: (ran.append(g) or True, "ok"),
        Limits(max_nodes=2, max_replans=1),
    ).solve("root")

    assert ran == ["first"]
    assert root.status == "failed"
    assert [c.goal for c in root.children] == ["first", "second", "third"]
    assert [c.status for c in root.children] == ["done", "skipped", "skipped"]
    assert root.children[1].result == "node budget used up"
    assert root.children[2].result == "skipped: node budget used up"
    assert "earlier sibling skipped" not in root.children[2].result


def test_tree_calls_carry_tree_node_parent_and_role(tmp_path, monkeypatch):
    import json as _json
    from types import SimpleNamespace

    from rat.recursive import RecursiveSolver, engine_callbacks

    metas: list[dict] = []

    class _FakeEngine:
        def probe_runtimes(self):
            return ()

        def choose_agent(self, prompt="", runtimes=None):
            return SimpleNamespace(agent="claude")

        def execute_once(self, lane, prompt, workdir, use_worktree=False, mode="build", call_meta=None, **_kw):
            metas.append(dict(call_meta or {}))
            text = '{"action": "do"}'
            if "Task: root" in prompt:
                text = _json.dumps({"action": "split", "subtasks": [{"goal": "leaf one"}]})
            return SimpleNamespace(response_text=text, check=None, result=SimpleNamespace(exit_code=0),
                                   verdict=SimpleNamespace(status="verified"))

    decide, run = engine_callbacks(_FakeEngine(), tmp_path, planner="claude", builder="claude")
    solver = RecursiveSolver(decide, run)
    root = solver.solve("root")
    assert root.status == "done"
    roles = [(m["role"], m["node_id"], m["parent_id"]) for m in metas]
    assert roles == [("planner", "n1", ""), ("planner", "n2", "n1"), ("leaf", "n2", "n1")]
    assert {m["tree_id"] for m in metas} == {solver.tree_id}
    assert decide("outside a tree") == '{"action": "do"}' and metas[-1] == {"role": "planner"}
