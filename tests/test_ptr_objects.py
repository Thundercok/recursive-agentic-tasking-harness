"""The object store: files, index, refs, derived cache and where the store lives (rat.ptr.objects)."""
from __future__ import annotations

import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from rat.ptr import hashing
from rat.ptr.errors import PtrError
from rat.ptr.objects import ObjectStore, store_root

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def store(tmp_path):
    with ObjectStore(tmp_path / "store") as s:
        yield s


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True,
                          capture_output=True, text=True).stdout.strip()


@pytest.fixture
def repo(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_PTR_STORE", raising=False)
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    (root / "f.py").write_text("x = 1\n")
    _git(root, "add", "f.py")
    _git(root, "commit", "-qm", "v1")
    return root


def _object_files(store: ObjectStore) -> list[Path]:
    top = store.root / "objects"
    return [p for p in top.rglob("*") if p.is_file() and p.relative_to(top).parts[0] != "tmp"]


def test_put_is_idempotent_and_stores_one_file(store):
    a = store.put_blob("hello\n", "code")
    b = store.put_blob(b"hello\r\n", "code")
    assert a == b
    files = _object_files(store)
    assert len(files) == 1 and files[0].parent.name == a.removeprefix("sha256:")[:2]


def test_get_returns_normalized_bytes_and_info_has_tokens_and_title(store):
    oid = store.put_blob("line  \n\n", "text", title="greeting", created_by="me")
    assert store.get(oid) == b"line\n"
    info = store.info(oid)
    assert (info.title, info.created_by, info.kind, info.type) == ("greeting", "me", "text", "blob")
    assert info.tokens >= 1 and info.size == 5


def test_prefix_resolution_and_ambiguity(store, monkeypatch):
    ids = iter(["sha256:" + "12345678" + "a" * 56, "sha256:" + "12345678" + "b" * 56])
    monkeypatch.setattr(hashing, "object_id", lambda t, c: next(ids))
    a = store.put_blob("one", "code")
    b = store.put_blob("two", "code")
    with pytest.raises(PtrError) as err:
        store.resolve_prefix("sha256:12345678")
    assert err.value.code == "AMBIGUOUS" and set(err.value.detail["candidates"]) == {a, b}
    assert store.resolve_prefix("sha256:12345678a") == a
    with pytest.raises(PtrError) as err:
        store.resolve_prefix("sha256:1234")
    assert err.value.code == "BAD_PTR"


def test_ref_cas(store):
    first, second = store.put_blob("1", "code"), store.put_blob("2", "code")
    store.ref_set("task/t1/result", first, None, by="a")
    with pytest.raises(PtrError) as err:
        store.ref_set("task/t1/result", second, None, by="b")
    assert err.value.code == "CAS_MISMATCH" and err.value.detail["current"] == first
    store.ref_set("task/t1/result", second, first, by="b")
    assert store.ref_get("task/t1/result") == second
    log = store.reflog("task/t1/result")
    assert [(e["old"], e["new"]) for e in log] == [(first, second), (None, first)]


def test_concurrent_ref_updates_only_one_wins(store):
    old = store.put_blob("old", "code")
    store.ref_set("r/x", old, None)
    news = [store.put_blob(f"new {i}", "code") for i in range(8)]
    script = textwrap.dedent("""
        import sys
        from rat.ptr.errors import PtrError
        from rat.ptr.objects import ObjectStore
        s = ObjectStore(sys.argv[1])
        try:
            s.ref_set("r/x", sys.argv[2], sys.argv[3])
        except PtrError as e:
            print(e.code)
        else:
            print("WON")
    """)
    procs = [subprocess.Popen([sys.executable, "-c", script, str(store.root), new, old], cwd=ROOT,
                              stdout=subprocess.PIPE, text=True) for new in news]
    outs = [p.communicate(timeout=60)[0].strip() for p in procs]
    assert outs.count("WON") == 1 and outs.count("CAS_MISMATCH") == 7, outs
    assert store.ref_get("r/x") in news


def test_derived_roundtrip_and_key_includes_model_and_version(store):
    src, out = store.put_blob("src", "code"), store.put_blob("answer", "text")
    store.derived_put("ask", 1, "m1", {"q": 1}, [src], out)
    assert store.derived_get("ask", 1, "m1", {"q": 1}, [src]) == out
    assert store.derived_get("ask", 1, "m2", {"q": 1}, [src]) is None
    assert store.derived_get("ask", 2, "m1", {"q": 1}, [src]) is None
    assert store.derived_latest("ask", 1, src) == out


def test_too_large_blob_is_refused(store, monkeypatch):
    monkeypatch.setenv("RAT_PTR_MAX_BLOB_MB", "0.001")
    with pytest.raises(PtrError) as err:
        store.put_blob("x" * 2000, "text")
    assert err.value.code == "TOO_LARGE"


def test_interrupted_write_leaves_no_partial_object(store, monkeypatch):
    import os

    def boom(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(OSError):
        store.put_blob("partial", "code")
    monkeypatch.undo()
    assert _object_files(store) == []
    assert list((store.root / "objects" / "tmp").iterdir()) == []
    with pytest.raises(PtrError):
        store.resolve_prefix(hashing.object_id("blob", b"partial")[:20])
    store.put_blob("partial", "code")
    assert len(_object_files(store)) == 1


def test_store_root_is_the_main_checkout_for_a_linked_worktree(repo, tmp_path):
    wt = tmp_path / "wt"
    _git(repo, "worktree", "add", "-q", str(wt))
    assert store_root(wt) == repo.resolve() / ".rat" / "objects"
    with ObjectStore.for_workdir(wt) as s:
        oid = s.put_blob("from the worktree", "text")
    with ObjectStore.for_workdir(repo) as s:
        assert s.get(oid) == b"from the worktree\n"


def test_store_root_outside_git_is_workdir_rat_objects(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_PTR_STORE", raising=False)
    monkeypatch.setenv("GIT_CEILING_DIRECTORIES", str(tmp_path))
    plain = tmp_path / "plain"
    plain.mkdir()
    assert store_root(plain) == plain.resolve() / ".rat" / "objects"


def test_env_override_wins(repo, tmp_path, monkeypatch):
    monkeypatch.setenv("RAT_PTR_STORE", str(tmp_path / "elsewhere"))
    assert store_root(repo) == tmp_path / "elsewhere"


def test_store_writes_its_own_gitignore(repo):
    (repo / ".gitignore").unlink(missing_ok=True)
    with ObjectStore.for_workdir(repo) as s:
        s.put_blob("anything", "text")
    assert (repo / ".rat" / "objects" / ".gitignore").read_text() == "*\n"
    assert _git(repo, "status", "--porcelain") == ""
