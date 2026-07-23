"""The plan compiler: which plans are refused, which steps get ordered, which are ready."""
from __future__ import annotations

import json

import pytest

from rat.graph import (
    Node, files_outside, leaf_errors, may_overlap, parse_plan, python_caches, ready_leaves, serialize_writers,
)


def mk(id, files=(), deps=(), **kw):
    return Node(id=id, goal=f"do {id}", files=list(files), depends_on=list(deps), **kw)


def test_two_steps_on_one_file_are_ordered_and_the_note_says_why():
    a, b = mk("a", ["rat/x.py"]), mk("b", ["rat/x.py"])
    assert serialize_writers([a, b]) == ["b waits for a: both may change rat/x.py"]
    assert (a.after, b.after, b.depends_on) == ([], ["a"], [])


def test_a_folder_overlaps_the_files_in_it_but_not_a_similar_name():
    assert may_overlap(mk("a", ["rat/ui/"]), mk("b", ["rat/ui/dock.py"]))
    assert not may_overlap(mk("a", ["rat/ui"]), mk("b", ["rat/ui_text.py"]))
    assert may_overlap(mk("a", ["."]), mk("b", ["rat/x.py"]))  # "." is the whole folder


def test_a_step_without_files_runs_alone():
    ns = [mk("a", ["x"]), mk("b"), mk("c", ["y"])]
    assert serialize_writers(ns) == ["b waits for a: b names no files", "c waits for b: b names no files"]
    assert ready_leaves(ns) == [ns[0]]


def test_an_indirect_dependency_needs_no_edge():
    ns = [mk("a", ["x"]), mk("b", ["y"], deps=["a"]), mk("c", ["x"], deps=["b"])]
    assert serialize_writers(ns) == [] and ns[2].after == []


def test_an_order_already_added_needs_no_second_edge():
    ns = [mk("a", ["x"]), mk("b", ["x"]), mk("c", ["x"])]
    serialize_writers(ns)
    assert [n.after for n in ns] == [[], ["a"], ["b"]]
    assert serialize_writers(ns) == []


def test_rank_decides_which_step_goes_first():
    ns = [mk("a", ["x"]), mk("b", ["x"])]
    serialize_writers(ns, rank=lambda n: {"a": 1, "b": 0}[n.id])
    assert [n.after for n in ns] == [["b"], []]


def test_after_waits_for_the_end_and_depends_on_needs_success():
    a, b, c = mk("a", ["x"], status="failed"), mk("b", ["x"]), mk("c", ["y"], deps=["a"])
    b.after = ["a"]
    assert ready_leaves([a, b, c]) == [b]


@pytest.mark.parametrize("end", ["done", "failed"])
def test_a_skipped_step_has_ended_only_once_what_it_waited_for_has(end):
    """b after c, c after a: c being skipped must not let b start beside a."""
    a, b, c = mk("a", ["x"], status="running"), mk("b", ["x"]), mk("c", ["x"], status="skipped")
    b.after, c.after = ["c"], ["a"]
    assert ready_leaves([a, b, c]) == []
    a.status = end
    assert ready_leaves([a, b, c]) == [b]


def test_a_skipped_step_passes_on_its_dependencies_and_its_groups():
    a, x = mk("a", ["x"], status="running"), mk("x", ["y"], status="failed")
    g = mk("g", deps=["a"], group=True)
    c = mk("c", ["x"], parent="g", status="skipped")
    d = mk("d", ["x"], deps=["c", "x"], status="skipped")  # two skips deep
    b = mk("b", ["x"])
    b.after = ["d"]
    assert ready_leaves([a, x, g, c, d, b]) == []
    a.status = "done"
    assert ready_leaves([a, x, g, c, d, b]) == [b]


def test_a_cycle_among_skipped_steps_in_an_odd_saved_file_does_not_recurse_for_ever():
    a, b, c = mk("a", ["x"], status="skipped"), mk("b", ["x"], status="skipped"), mk("c", ["x"])
    a.after, b.after, c.after = ["b"], ["a"], ["a"]
    assert ready_leaves([a, b, c]) == [c]


def test_a_groups_dependency_reaches_its_children():
    a, g = mk("a", ["x"]), mk("g", deps=["a"], group=True)
    child = mk("g1", ["y"], parent="g")
    assert ready_leaves([a, g, child]) == [a]
    a.status = "done"
    assert ready_leaves([a, g, child]) == [child]


@pytest.mark.parametrize("files", [["/etc/x"], ["~/x"], ["C:/x"], ["../x"], ["a/../../x"], ["tests/*.py"], ["a?.py"]])
def test_bad_paths_are_plan_errors(files):
    assert leaf_errors(mk("a", files, check="true"))


def test_bracketed_folder_names_are_not_wildcards():
    assert leaf_errors(mk("a", ["app/[id]/page.tsx"], check="true")) == []


def test_a_step_needs_a_check_or_a_reason():
    assert "check" in leaf_errors(mk("a", ["x"]))[0]
    assert leaf_errors(mk("a", ["x"], no_check="docs only")) == []


def _plan(*leaves):
    return parse_plan(json.dumps({"leaves": list(leaves)}))


@pytest.mark.parametrize("bad", ["fix1", "fix12", "root"])
def test_reserved_ids_are_refused(bad):
    nodes, _, errors = _plan({"id": bad, "goal": "g", "check": "true"})
    assert nodes is None and errors == [f"id {bad!r} is reserved"]


def test_a_plan_reports_leaf_errors_but_a_group_needs_no_check():
    nodes, _, errors = _plan({"id": "a", "goal": "g"})
    assert nodes is None and "a: give a check" in errors[0]
    nodes, _, errors = _plan({"id": "g", "goal": "g", "children": [{"id": "k", "goal": "g", "no_check": " docs "}]})
    assert errors == [] and [n.no_check for n in nodes] == ["", "docs"]


def test_paths_that_differ_only_in_case_overlap():
    assert may_overlap(mk("a", ["Src/App.py"]), mk("b", ["src/app.py"]))
    assert may_overlap(mk("a", ["SRC"]), mk("b", ["src/app.py"]))


def test_files_outside_a_step_follow_the_same_folder_rule():
    changed = ["src/a.py", "SRC/deep/b.py", "src2/c.py", "../d.py"]
    assert files_outside(mk("a", ["src/"]), changed) == ["src2/c.py", "../d.py"]
    assert files_outside(mk("a"), changed) == []


def test_python_caches_count_unless_the_step_names_them():
    changed = ["src/a.py", "src/__pycache__/a.pyc", "src/__pycache__/note.txt", "b.pyc", "pycache.py"]
    assert python_caches(mk("a", ["src/"]), changed) == ["src/__pycache__/a.pyc", "src/__pycache__/note.txt", "b.pyc"]
    assert python_caches(mk("a", ["src/__pycache__", "b.pyc"]), changed) == []
    assert python_caches(mk("a"), changed) == ["src/__pycache__/a.pyc", "src/__pycache__/note.txt", "b.pyc"]
