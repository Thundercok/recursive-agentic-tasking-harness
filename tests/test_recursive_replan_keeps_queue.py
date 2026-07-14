from rat.recursive import RecursiveSolver


def test_replan_keeps_the_subtasks_still_queued():
    seen = {}

    def decide(prompt):
        if prompt.startswith("A sub-task of this task failed"):
            seen["replan"] = prompt
            return '{"action": "split", "subtasks": ["B2"]}'
        if "Task: r" in prompt:
            return '{"action": "split", "subtasks": ["A", "B", "C", "D"]}'
        return '{"action": "do"}'

    ran = []
    root = RecursiveSolver(decide, lambda g, c: (ran.append(g) or g != "B", g)).solve("r")
    assert ran == ["A", "B", "B2", "C", "D"]
    assert root.status == "done"
    assert "- C" in seen["replan"] and "- D" in seen["replan"]   # the planner is told what is still queued
