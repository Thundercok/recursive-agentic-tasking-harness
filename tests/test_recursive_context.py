import json

from rat.recursive import ContextMetrics, RecursiveSolver, Subtask, TaskNode
from rat.tokens import estimate_tokens


def test_context_metrics_measures_inherited_and_overlap_deterministically():
    parent_ctx = "\n".join([
        "Constraint: keep API backwards compatible",
        "Note about rat/a.py: update handler",
        "Unrelated detail about rat/z.py: " + ("x" * 120),
    ])
    parent = TaskNode(goal="update handlers")
    sub = Subtask(goal="edit a", files=["rat/a.py"])

    ctx1, m1 = RecursiveSolver._build_child_context(parent, parent_ctx, sub)
    ctx2, m2 = RecursiveSolver._build_child_context(parent, parent_ctx, sub)

    assert ctx1 == ctx2
    assert m1 == m2
    assert isinstance(m1, ContextMetrics)
    assert m1.is_estimate is True
    assert m1.parent_context_est_tokens == estimate_tokens(parent_ctx)
    assert m1.inherited_context_est_tokens > 0
    assert m1.child_specific_est_tokens == estimate_tokens("Scoped files: rat/a.py")
    assert m1.dependency_context_est_tokens == 0
    assert m1.estimated_overlap_tokens > 0
    assert m1.estimated_overlap_tokens <= m1.total_child_input_est_tokens
    assert m1.total_child_input_est_tokens == estimate_tokens(ctx1)


def test_context_metrics_tracks_child_specific_and_dependency_context():
    parent_ctx = "Constraint: always validate inputs\nUnrelated parent note"

    def decide(prompt):
        if "Task: root" in prompt:
            return json.dumps({
                "action": "split",
                "subtasks": [
                    {"goal": "first", "files": ["rat/a.py"], "context": "child-only hint for first"},
                    {"goal": "second", "files": ["rat/a.py"], "context": "child-only hint for second", "depends_on": ["first"]},
                ],
            })
        return '{"action": "do"}'

    root = RecursiveSolver(decide, lambda g, c: (True, f"finished {g}")).solve("root", context=parent_ctx)
    assert root.context_metrics is None

    first, second = root.children
    assert first.context_metrics is not None
    assert first.context_metrics.is_estimate is True
    assert first.context_metrics.child_specific_est_tokens > 0
    assert first.context_metrics.dependency_context_est_tokens == 0
    assert first.context_metrics.estimated_overlap_tokens == 0

    assert second.context_metrics is not None
    assert second.context_metrics.is_estimate is True
    assert second.context_metrics.parent_context_est_tokens == estimate_tokens(parent_ctx)
    assert second.context_metrics.child_specific_est_tokens > 0
    assert second.context_metrics.dependency_context_est_tokens > 0
    assert second.context_metrics.total_child_input_est_tokens > first.context_metrics.total_child_input_est_tokens
