from __future__ import annotations

import pytest

from rat.ptr import contract as c
from rat.ptr.errors import PtrError
from rat.ptr.hashing import short_id
from rat.ptr.tools import ToolContext, deref
from rat.tokens import estimate_tokens
from tests.ptr_fixtures import make_repo, open_store


@pytest.fixture
def repo(tmp_path, monkeypatch):
    return make_repo(tmp_path, monkeypatch)


@pytest.fixture
def store(tmp_path):
    yield from open_store(tmp_path)


def test_pin_inputs_pins_refs_and_worktree_paths(repo, store):
    oid = store.put_blob("hello\n", "text")
    store.ref_set("x", oid, None)
    (repo / "a.py").write_text("v2\n")  # uncommitted work is what the child reads
    root = c.current_root(repo)
    pins = c.pin_inputs(store, [("ptr://ref/x", "r"), ("ptr://repo/a.py@wt", "file")], workdir=repo, repo_root=root)
    assert pins[0] == c.PinnedInput(f"ptr://ref/x@{short_id(oid)}", oid, "r")
    assert pins[1].ptr == f"ptr://repo/a.py@{c.root_sha(root)[:12]}"
    (repo / "a.py").write_text("v3\n")
    text = deref(ToolContext(repo, store), pins[1].ptr).text
    assert "v2" in text and "v3" not in text
    with pytest.raises(PtrError) as exc:
        c.pin_inputs(store, [("ptr://ref/missing", "")], workdir=repo, repo_root=root)
    assert exc.value.code == "NOT_FOUND"


def test_pin_inputs_is_deterministic_and_dedupes_by_oid(repo, store):
    oid = store.put_blob("same\n", "text")
    store.ref_set("y", oid, None)
    raw = [(f"ptr://blob/{short_id(oid)}", "one"), ("ptr://ref/y", "two"), ("ptr://repo/b.py@wt", "file")]
    root = c.current_root(repo)
    first = c.make_brief(store, ns="tree/t/a", path="tree", parent="", task="t", inputs=raw, workdir=repo)
    again = c.make_brief(store, ns="tree/t/a", path="tree", parent="", task="t", inputs=raw, workdir=repo)
    assert first.repo_root == root
    assert [i.why for i in first.inputs] == ["one; two", "file"]
    assert c.render_brief(store, first, workdir=repo) == c.render_brief(store, again, workdir=repo)
    text = c.render_brief(store, first, workdir=repo)
    assert text.startswith(f"[BRIEF tree/t/a · root git-tree:{c.root_sha(root)[:12]} · deref budget 40,000 tok]")
    assert c.REPORT_HINT in text and text.endswith("[/BRIEF]")


def test_ptr_in_task_text_is_rewritten_pinned(repo, store):
    oid = store.put_blob("x\n", "text")
    store.ref_set("x", oid, None)
    task = c.pin_task_text(store, "fix what ptr://ref/x says.", workdir=repo, repo_root="")
    assert task == f"fix what ptr://ref/x@{short_id(oid)} says."


def test_brief_and_report_roundtrip_through_refs(repo, store):
    brief = c.make_brief(store, ns="tree/t/a", path="tree", parent="tree/t", task="t",
                         inputs=[("ptr://repo/a.py@wt", "file")], workdir=repo, check="true")
    ptr = c.save_brief(store, brief)
    assert ptr.startswith("ptr://ref/tree/t/a/brief@sha256:")
    assert c.load_brief(store, "tree/t/a") == brief
    with pytest.raises(PtrError) as exc:
        c.save_brief(store, c.ChildBrief(**{**brief.__dict__, "task": "other"}))
    assert exc.value.code == "CAS_MISMATCH"
    report = c.ChildReport("tree/t/a", "done", "did it", "agent", (c.OutputRef("ptr://blob/x", "patch", "p"),), "",
                           (c.ReadEntry(brief.inputs[0].oid, "deref", "a.py", 12),), brief.repo_root, "", 12)
    c.save_report(store, report)
    assert c.load_report(store, "tree/t/a") == report
    assert c.load_report(store, "tree/t/none") is None


def test_render_report_card_is_capped(store):
    oids = [store.put_blob(f"out {i}\n", "text") for i in range(10)]
    outs = tuple(c.OutputRef(f"ptr://blob/{short_id(oid)}", "text", f"out {i}") for i, oid in enumerate(oids))
    summary = " ".join(f"word{i}" for i in range(400))
    report = c.ChildReport("tree/t/a", "done", summary, "agent", outs, "", (), "", "")
    card = c.render_report_card(store, report, report_ptr="ptr://ref/tree/t/a/report")
    lines = card.splitlines()
    assert lines[0] == "[CHILD REPORT · done · a (tree/t/a)]" and lines[-1] == "[/CHILD REPORT]"
    assert len(lines[1].split()) <= 151
    assert "+4 more in ptr://ref/tree/t/a/report" in card
    assert estimate_tokens(card) <= 350
