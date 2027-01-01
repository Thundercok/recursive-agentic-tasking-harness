"""Garbage collection of the pointer store (rat.ptr.gc)."""
from __future__ import annotations

import time

import pytest

from rat.ptr import tools
from rat.ptr.gc import gc
from rat.ptr.objects import ObjectStore
from rat.ptr.tools import ToolContext

LATER = 15 * 86_400


@pytest.fixture
def store(tmp_path):
    with ObjectStore(tmp_path / "store") as s:
        yield s


def _exists(store: ObjectStore, oid: str) -> bool:
    return store.path_of(oid).exists()


def test_unreferenced_old_blob_is_swept_and_refd_one_kept(store):
    loose, kept = store.put_blob("loose", "code"), store.put_blob("kept", "code")
    store.ref_set("task/t/out", kept, None)
    report = gc(store, now=time.time() + LATER)
    assert not _exists(store, loose) and _exists(store, kept)
    assert report.swept == 1 and report.swept_bytes == 5 and report.marked == 1


def test_recent_blob_survives_grace(store):
    oid = store.put_blob("fresh", "code")
    report = gc(store)
    assert _exists(store, oid) and report.kept_by_grace == 1 and report.swept == 0


def test_pins_are_roots(store):
    oid = store.put_blob("pinned", "code")
    store.pin("tree-ab12", [oid])
    gc(store, now=time.time() + LATER)
    assert _exists(store, oid)
    store.unpin("tree-ab12")
    gc(store, now=time.time() + LATER)
    assert not _exists(store, oid)


def test_tree_children_and_derived_inputs_are_marked(store):
    leaf = store.put_blob("leaf", "code")
    raw_log = store.put_blob(b"\x1b[1mbold\x1b[0m\n", "log")
    tree = store.put_tree([("leaf", "code", leaf), ("log", "log", raw_log)])
    src, answer = store.put_blob("source", "code"), store.put_blob("answer", "text")
    store.derived_put("ask", 1, "m", {}, [src], answer)
    store.ref_set("t/tree", tree, None)
    store.ref_set("t/answer", answer, None)
    gc(store, now=time.time() + LATER)
    for oid in (leaf, raw_log, store.info(raw_log).raw_of, tree, src, answer):
        assert _exists(store, oid)
    assert store.derived_get("ask", 1, "m", {}, [src]) == answer


def test_derived_output_lives_while_its_inputs_do(store):
    src, answer = store.put_blob("source", "code"), store.put_blob("answer", "text")
    store.derived_put("ask", 1, "m", {}, [src], answer)
    store.ref_set("t/src", src, None)
    gc(store, now=time.time() + LATER)
    assert _exists(store, answer)


def test_swept_blob_deref_says_gone_with_summary(store, tmp_path):
    oid = store.put_blob("will go\n", "text", title="a note that goes")
    gc(store, now=time.time() + LATER)
    res = tools.deref(ToolContext(tmp_path, store), f"ptr://blob/{oid[:20]}")
    assert not res.ok and res.detail["code"] == "GONE" and res.detail["summary"] == "a note that goes"


def test_dry_run_deletes_nothing(store):
    oid = store.put_blob("loose", "code")
    report = gc(store, dry_run=True, now=time.time() + LATER)
    assert report.swept == 1 and _exists(store, oid) and store.info(oid).size == 5


def test_derived_lru_eviction_keeps_inputs(store, monkeypatch):
    monkeypatch.setenv("RAT_PTR_DERIVED_MAX_MB", str(1500 / 1024 / 1024))
    src = store.put_blob("source", "code")
    store.ref_set("t/src", src, None)
    outs = []
    for i in range(3):
        out = store.put_blob(f"{i}" * 1000, "text")
        store.derived_put("ask", 1, f"m{i}", {}, [src], out)
        outs.append(out)
        time.sleep(0.01)
    report = gc(store, now=time.time() + LATER)
    assert report.derived_evicted == 2 and _exists(store, src)
    assert store.derived_get("ask", 1, "m2", {}, [src]) == outs[2]
    assert store.derived_get("ask", 1, "m0", {}, [src]) is None and not _exists(store, outs[0])
