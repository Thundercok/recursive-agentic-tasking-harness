from __future__ import annotations

import json

import pytest

from rat.ptr import api, cli
from rat.ptr import contract as c
from rat.ptr import session as sess
from tests.ptr_fixtures import make_repo, open_store


@pytest.fixture
def repo(tmp_path, monkeypatch):
    return make_repo(tmp_path, monkeypatch)


@pytest.fixture
def store(tmp_path):
    yield from open_store(tmp_path)


def brief(ns="tree/t/a", budget=40_000):
    return c.ChildBrief(ns, "tree", "", "t", (), "", budget=c.DerefBudget(budget), write_ns=(ns + "/",))


def call(name, args, workdir):
    ctx = api.context_from_env(workdir)
    try:
        return api.call_tool(name, args, ctx)
    finally:
        ctx.store.close()


def test_session_binds_folder_and_nested_workdir_finds_it(repo, store):
    (repo / "sub").mkdir()
    assert sess.current_session(repo / "sub", store) is None
    with sess.child_session(store, brief(), repo) as s:
        found = sess.current_session(repo / "sub", store)
        assert found == s and found.write_ns == ("tree/t/a/",)
        ctx = api.context_from_env(repo / "sub")
        assert ctx.agent == "tree/t/a" and ctx.session == s
        ctx.store.close()
    assert sess.current_session(repo / "sub", store) is None


def test_env_ns_overrides_folder_binding(repo, store, monkeypatch):
    with sess.child_session(store, brief(), repo):
        monkeypatch.setenv("RAT_PTR_NS", "tree/t/b")
        assert sess.current_session(repo, store).ns == "tree/t/b"


def test_reads_are_logged_with_paths_only_inside_a_session(repo, store):
    assert call("deref", {"ptr": "ptr://repo/a.py@wt"}, repo).ok
    assert not list((store.root / "sessions").glob("*.reads.jsonl")) if (store.root / "sessions").is_dir() else True
    with sess.child_session(store, brief(), repo) as s:
        assert call("deref", {"ptr": "ptr://repo/a.py@wt"}, repo).ok
        assert call("peek", {"ptr": "ptr://repo/b.py@wt"}, repo).ok
        entries = sess.read_entries(s)
    assert [(e.path, e.source) for e in entries] == [("a.py", "deref"), ("b.py", "deref")]
    assert entries[0].tokens > 0 and entries[1].tokens == 0
    assert sess.deref_spent(s) == entries[0].tokens


def test_deref_budget_refuses_with_budget_code_and_peek_still_works(repo, store):
    with sess.child_session(store, brief(budget=1), repo):
        assert call("deref", {"ptr": "ptr://repo/a.py@wt"}, repo).ok
        refused = call("deref", {"ptr": "ptr://repo/b.py@wt"}, repo)
        assert not refused.ok and refused.detail["code"] == "BUDGET"
        assert "grep" in refused.text and "peek" in refused.text
        assert not call("ask", {"ptr": "ptr://repo/b.py@wt", "question": "q"}, repo).ok
        assert call("peek", {"ptr": "ptr://repo/b.py@wt"}, repo).ok
    events = (store.root / "events.jsonl").read_text().splitlines()
    assert json.loads(events[-1])["type"] == "budget_refused"


def test_report_tool_requires_a_session_and_replaces_its_draft(repo, store):
    out = call("report", {"summary": "done"}, repo)
    assert not out.ok and out.detail["code"] == "NO_SESSION"
    with sess.child_session(store, brief(), repo):
        assert call("report", {"summary": "first"}, repo).ok
        second = call("report", {"summary": "second", "output": ["ptr://repo/a.py@wt=code"], "status": "partial"}, repo)
        assert second.ok, second.text
    draft = sess.load_draft(store, "tree/t/a")
    assert draft["summary"] == "second" and draft["status"] == "partial"
    assert draft["outputs"][0]["ptr"] == "ptr://repo/a.py@wt" and draft["outputs"][0]["kind"] == "code"
    assert len(store.reflog("tree/t/a/report-draft")) == 2


def test_report_tool_is_offered_by_cli_and_ollama_adapters_via_registry():
    names = [t["function"]["name"] for t in api.tool_schemas(prefix="ptr_", local_model=True)]
    assert "ptr_report" in names
    args = cli.build_parser().parse_args(["report", "--summary", "s", "--output", "ptr://x", "--output", "ptr://y"])
    assert args.summary == "s" and args.output == ["ptr://x", "ptr://y"]


def test_stale_binding_of_dead_process_is_ignored_after_ttl(repo, store, monkeypatch):
    s = sess.open_session(store, brief(), repo)
    fp = next((store.root / "sessions").glob("*.json"))
    fp.write_text(json.dumps({**json.loads(fp.read_text()), "pid": 2 ** 22 + 12345, "started": 0}))
    assert sess.current_session(repo, store) is None
    monkeypatch.setenv("RAT_PTR_SESSION_TTL_S", str(10 ** 12))
    assert sess.current_session(repo, store) == s
    sess.close_session(store, s)
