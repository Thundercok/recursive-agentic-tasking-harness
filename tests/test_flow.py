"""flow: the turn graph as a table. Every path through it is walked here."""
from __future__ import annotations

from itertools import product

import pytest

from rat.flow import (
    CALLS, EDGES, ENDS, GOOD_ENDS, LIMITS, Step, after, draw_map, is_bug, next_edge, path_text, wants_check_repaired,
)

NODES = {e.node for e in EDGES}
BASE = {n: ("changed", "unchanged") for n in ("do", "continue", "stronger", "go_on")}  # one of these always holds there


def _fact_sets(node: str) -> list[frozenset[str]]:
    """The fact sets `node` can produce: each fact alone, beside what holds in every attempt."""
    own = {e.fact for e in EDGES if e.node == node} - set(BASE.get(node, ()))
    sets = [frozenset({f}) for f in own] if node not in BASE else [
        frozenset({f, b}) for f, b in product(own | {"changed", "unchanged"}, BASE[node])
        if {f, b} != {"changed", "unchanged"}]
    return sets


def _walk(shut=frozenset(), start="do", visits=None, order=False):
    """Every (path, end edge) from `start`; the path holds (node, facts). With `order`, a leg also ends where it would
    go on: the next leg starts there with fresh limits."""
    todo = [(((start, None),), dict(visits or {}))]
    while todo:
        path, visits = todo.pop()
        node = path[-1][0]
        for facts in _fact_sets(node):
            edge = next_edge(node, facts, visits, shut=shut)
            done = (*path[:-1], (node, facts))
            to = after(edge, order)
            if to in ENDS or to == "go_on":
                yield done, edge
            else:
                assert len(path) < 40
                todo.append(((*done, (to, None)), {**visits, to: visits.get(to, 0) + 1}))


@pytest.mark.parametrize("shut", [frozenset(), frozenset({"prove"}), frozenset({"fix", "stronger"}), frozenset(LIMITS)])
def test_every_path_ends_within_six_calls(shut):
    calls = [sum(n in CALLS for n, _ in path) for path, _ in _walk(shut)]
    assert calls and max(calls) <= 6


def _reached(walked) -> tuple[set[str], set[str]]:
    return {n for path, _ in walked for n, _ in path}, {e.to for _, e in walked}


def test_every_end_and_every_node_is_reachable():
    nodes, ends = _reached(list(_walk()))
    only_orders = {"ask", "go_on", "done", "needs you"}
    assert not (nodes | ends) & only_orders  # a turn without an order goes the way it always did
    more_nodes, more_ends = _reached([*_walk(order=True), *_walk(start="go_on", order=True)])
    assert nodes | more_nodes == NODES
    assert (ends | more_ends) - {"go_on"} == set(ENDS) - {"cancelled"}


def test_an_order_goes_on_at_most_three_times():
    assert LIMITS["go_on"] == 3
    ends = {e.to for _, e in _walk(start="go_on", visits={"go_on": 3}, order=True)}
    assert "go_on" not in ends and {"done", "needs you", "stopped", "failed"} == ends
    assert "go_on" in {e.to for _, e in _walk(start="go_on", visits={"go_on": 2}, order=True)}


@pytest.mark.parametrize("start", ["do", "go_on"])
def test_a_leg_of_an_order_is_at_most_six_calls(start):
    assert max(sum(n in CALLS for n, _ in path) for path, _ in _walk(start=start, order=True)) <= 6


def test_a_done_order_is_done_even_when_its_tokens_are_spent():
    assert next_edge("ask", frozenset({"no_question", "spent"}), {}).to == "done"
    assert next_edge("ask", frozenset({"whats_next", "yours", "spent"}), {}).to == "done"
    assert next_edge("ask", frozenset({"go", "spent"}), {}).to == "stopped"
    assert next_edge("ask", frozenset({"go", "idle"}), {}).to == "needs you"


def test_a_shut_go_on_needs_you():
    assert next_edge("ask", frozenset({"go"}), {}, shut=frozenset({"go_on"})).to == "needs you"


def test_a_ref_that_is_gone_stops_every_node():
    for node in NODES:
        edge = next_edge(node, frozenset({"refs", "changed", "red", "go"}), {})
        assert (edge.to, edge.fact) == ("stopped", "refs")
        assert next_edge(node, frozenset({"refs", "cancelled"}), {}).to == "cancelled"


def test_only_a_good_end_of_an_order_is_asked_about():
    for edge in EDGES:
        assert after(edge, False) == edge.to
        assert after(edge, True) == ("ask" if edge.to in GOOD_ENDS else edge.to)


def test_proven_only_after_a_passed_check_and_a_failing_old_code():
    for path, edge in _walk():
        if edge.to == "proven":
            assert path[-1] == ("prove", frozenset({"old_fails"})) and path[-2] == ("check", frozenset({"green"}))


def test_a_first_attempt_that_passes_is_one_call():
    paths = [p for p, e in _walk() if e.to == "proven"]
    assert min(sum(n in CALLS for n, _ in p) for p in paths) == 1


@pytest.mark.parametrize("shut, visits", [({"fix"}, {}), (set(), {"fix": 2})])
def test_a_shut_or_used_up_node_falls_through_to_the_next_row(shut, visits):
    assert next_edge("check", frozenset({"red"}), visits, shut=frozenset(shut)).to == "failed"
    assert next_edge("check", frozenset({"red"}), {"fix": 1}).to == "fix"


def test_a_limit_can_be_raised():
    assert next_edge("do", frozenset({"capped", "changed"}), {"continue": 1}, {**LIMITS, "continue": 2}).to == "continue"


def test_asked_with_stronger_used_up_goes_on_by_what_changed():
    assert next_edge("stronger", frozenset({"asked", "changed"}), {"stronger": 1}).to == "rules"
    assert next_edge("stronger", frozenset({"asked", "unchanged"}), {"stronger": 1}).to == "answered"


def test_cancelled_ends_from_every_node():
    for node in NODES:
        assert next_edge(node, frozenset({"cancelled", "changed", "red"}), {}).to == "cancelled"


def test_a_fact_the_table_does_not_know_is_an_error():
    with pytest.raises(ValueError, match="check"):
        next_edge("check", frozenset({"purple"}), {})


def test_the_map_names_every_edge():
    text = "\n".join(draw_map())
    for e in EDGES:
        assert e.node in text and e.to in text
    assert max(len(row) for row in draw_map()) <= 78


def test_the_path_line_hides_rules_that_found_nothing():
    path = [Step("do"), Step("rules"), Step("check", ok=False), Step("fix"), Step("rules", ok=False)]
    assert path_text(path) == "do ✓ → check ✗ → fix ✓ → rules ✗"
    assert path_text([Step("do"), Step("rules"), Step("check", "unchecked")]) == "do ✓"
    assert path_text([Step("check"), Step("prove", "unknown", ok=False)]) == "check ✓"
    assert path_text([Step("do"), Step("ask", "go"), Step("go_on"), Step("ask", "yours")]) == "do ✓ → go_on ✓"


@pytest.mark.parametrize("text, want", [
    ("fix the parser", True), ("sửa lỗi đăng nhập", True), ("app bị crash khi mở", True), ("Fixes the login bug", True),
    ("Traceback (most recent call last):\n  File ...", True), ("nút này bị hỏng", True),
    ("add a --dry-run flag", False), ("thêm nút xuất file", False), ("add a prefix option", False), ("", False),
    ("sửa màu nút", False), ("debug panel: add a toggle", False),
])
def test_is_bug(text, want):
    assert is_bug(text) is want


@pytest.mark.parametrize("prompt, want", [
    ("fix the failing test", True), ("make the tests pass", True), ("why is CI red? repair it", True),
    ("fix the lint errors", True), ("sửa mấy test bị lỗi", True),
    ("add a flag and a test for it", False), ("fix the login bug", False), ("add a password field", False), ("", False),
])
def test_wants_the_check_repaired(prompt, want):
    assert wants_check_repaired(prompt) is want
