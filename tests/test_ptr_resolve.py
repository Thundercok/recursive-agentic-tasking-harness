"""Pointer resolution: repo files through git, views, refs (rat.ptr.resolve)."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from rat.ptr.errors import PtrError
from rat.ptr.objects import ObjectStore
from rat.ptr.resolve import resolve

SRC = "import os\n\n\ndef foo(x):\n    return x + 1\n\n\nclass Bar:\n    def run(self):\n        return 2\n"


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True,
                          capture_output=True, text=True).stdout.strip()


@pytest.fixture
def store(tmp_path):
    with ObjectStore(tmp_path / "store") as s:
        yield s


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    (root / "f.py").write_text("v1\n")
    (root / "m.py").write_text(SRC)
    _git(root, "add", ".")
    _git(root, "commit", "-qm", "v1")
    return root


def test_repo_pointer_at_commit_reads_that_version_even_after_the_file_changed(store, repo):
    sha = _git(repo, "rev-parse", "HEAD")
    (repo / "f.py").write_text("v2\n")
    old = resolve(store, f"ptr://repo/f.py@{sha}", workdir=repo)
    new = resolve(store, "ptr://repo/f.py@wt", workdir=repo)
    assert (old.data, new.data) == (b"v1\n", b"v2\n") and old.oid != new.oid
    assert resolve(store, f"ptr://repo/f.py@{sha[:10]}", workdir=repo).oid == old.oid


def test_repo_pointer_at_a_tree_snapshot_reads_uncommitted_content(store, repo):
    from rat.worktree import snapshot_tree

    (repo / "f.py").write_text("uncommitted\n")
    tree = snapshot_tree(repo)
    assert tree
    assert resolve(store, f"ptr://repo/f.py@{tree}", workdir=repo).data == b"uncommitted\n"
    assert _git(repo, "status", "--porcelain") == "M f.py"  # the real index was not touched


def test_repo_pointer_outside_git(store, tmp_path, monkeypatch):
    monkeypatch.setenv("GIT_CEILING_DIRECTORIES", str(tmp_path))
    plain = tmp_path / "plain"
    plain.mkdir()
    (plain / "a.txt").write_text("here\n")
    assert resolve(store, "ptr://repo/a.txt@wt", workdir=plain).data == b"here\n"
    with pytest.raises(PtrError) as err:
        resolve(store, "ptr://repo/a.txt@abcdef12", workdir=plain)
    assert err.value.code == "NOT_A_REPO"


def test_line_view_is_its_own_blob_and_dedupes(store):
    base = store.put_blob("a\nb\nc\nd\n", "code")
    one = resolve(store, f"ptr://blob/{base}#L2-3")
    two = resolve(store, f"ptr://blob/{base[:20]}#L2-3")
    assert one.oid == two.oid != base and one.base_oid == base
    assert one.data == b"b\nc\n" and store.info(one.oid).created_by == "view"
    assert resolve(store, f"ptr://blob/{base}#L3-99").data == b"c\nd\n"
    with pytest.raises(PtrError):
        resolve(store, f"ptr://blob/{base}#L9-12")


def test_symbol_view_python(store, repo):
    r = resolve(store, "ptr://repo/m.py#sym=foo@wt", workdir=repo)
    assert r.data == b"def foo(x):\n    return x + 1\n"
    assert resolve(store, "ptr://repo/m.py#sym=Bar.run@wt", workdir=repo).data.strip().startswith(b"def run")
    with pytest.raises(PtrError) as err:
        resolve(store, "ptr://repo/m.py#sym=nope@wt", workdir=repo)
    assert err.value.code == "NOT_FOUND" and {"foo", "Bar", "run"} <= set(err.value.detail["symbols"])


def test_symbol_view_typescript(store, tmp_path):
    (tmp_path / "a.ts").write_text("export function hello(): number {\n  return 1;\n}\n\nconst x = 2;\n")
    r = resolve(store, "ptr://repo/a.ts#sym=hello@wt", workdir=tmp_path)
    assert r.data.startswith(b"export function hello") and b"const x" not in r.data


def test_path_escape_is_denied(store, repo):
    with pytest.raises(PtrError) as err:
        resolve(store, "ptr://repo/../x@wt", workdir=repo)
    assert err.value.code == "DENIED"


def test_pinned_ref_returns_pinned_content_and_reports_current(store):
    a, b = store.put_blob("first", "code"), store.put_blob("second", "code")
    store.ref_set("task/t1/out", a, None)
    store.ref_set("task/t1/out", b, a)
    r = resolve(store, f"ptr://ref/task/t1/out@{a[:16]}")
    assert r.data == b"first" and r.detail["current"] == b
    assert resolve(store, "ptr://ref/task/t1/out").data == b"second"


def test_tree_entry_path(store):
    leaf = store.put_blob("leaf\n", "text")
    inner = store.put_tree([("leaf.txt", "text", leaf)])
    top = store.put_tree([("sub", "tree", inner)])
    assert resolve(store, f"ptr://tree/{top}/sub/leaf.txt").data == b"leaf\n"
    with pytest.raises(PtrError) as err:
        resolve(store, f"ptr://tree/{top}/nope")
    assert err.value.code == "NOT_FOUND"
