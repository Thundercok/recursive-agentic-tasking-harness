from __future__ import annotations

import subprocess

import pytest

from rat.ptr import contract as c
from rat.ptr import staleness
from tests.ptr_fixtures import make_repo, open_store


@pytest.fixture
def repo(tmp_path, monkeypatch):
    return make_repo(tmp_path, monkeypatch)


@pytest.fixture
def store(tmp_path):
    yield from open_store(tmp_path)


def report(base_root, *paths):
    reads = tuple(c.ReadEntry(f"sha256:{i:064x}", "deref", p) for i, p in enumerate(paths))
    return c.ChildReport("tree/t/a", "done", "s", "agent", (), "", reads, base_root, "")


def test_equal_roots_fresh_without_git_calls(store, tmp_path, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("git was called")
    monkeypatch.setattr(subprocess, "run", boom)
    sr = staleness.check_report(store, report("git-tree:abc", "a.py"), tmp_path, new_root="git-tree:abc")
    assert sr.verdict == "fresh" and sr.changed_paths == () and sr.line() == "fresh"


def test_change_outside_read_set_is_stale_irrelevant(repo, store):
    old = staleness.current_root(repo)
    (repo / "b.py").write_text("b2\n")
    sr = staleness.check_report(store, report(old, "a.py"), repo)
    assert (sr.verdict, sr.changed_paths, sr.relevant) == ("stale_irrelevant", ("b.py",), ())


def test_change_in_read_set_is_stale_relevant_and_lists_paths(repo, store):
    old = staleness.current_root(repo)
    (repo / "a.py").write_text("v2\n")
    (repo / "c.py").write_text("new\n")
    sr = staleness.check_report(store, report(old, "a.py"), repo)
    assert sr.verdict == "stale_relevant" and sr.relevant == ("a.py",) and set(sr.changed_paths) == {"a.py", "c.py"}
    assert sr.line() == "stale_relevant: a.py"


def test_change_to_own_changed_file_is_relevant(repo, store):
    old = staleness.current_root(repo)
    (repo / "b.py").write_text("b2\n")
    sr = staleness.check_report(store, report(old), repo, own_changes=["b.py"])
    assert sr.verdict == "stale_relevant" and sr.relevant == ("b.py",)


def test_moved_ref_input_is_relevant_drift(repo, store):
    first = store.put_blob("one\n", "text")
    store.ref_set("plan", first, None)
    brief = c.make_brief(store, ns="tree/t/a", path="tree", parent="", task="t", inputs=[("ptr://ref/plan", "")],
                         workdir=repo)
    assert staleness.check_brief(store, brief, repo).verdict == "fresh"
    second = store.put_blob("two\n", "text")
    store.ref_set("plan", second, first)
    sr = staleness.check_brief(store, brief, repo)
    assert sr.verdict == "stale_relevant" and sr.ref_drift == (("plan", first, second),) and sr.relevant == ("ref:plan",)
