"""The pointer tools as plain functions (rat.ptr.tools)."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from rat.ptr import tools
from rat.ptr.objects import ObjectStore
from rat.ptr.tools import ToolContext


@pytest.fixture
def ctx(tmp_path):
    store = ObjectStore(tmp_path / "store")
    yield ToolContext(tmp_path, store)
    store.close()


def _body(text: str) -> str:
    return text.rsplit("\n… more:", 1)[0]


def test_deref_pages_on_line_boundaries(ctx):
    data = "".join(f"line {i} {'x' * (i % 17)}\n" for i in range(10_000))
    oid = ctx.store.put_blob(data, "code")
    parts, cursor, calls = [], None, 0
    while True:
        res = tools.deref(ctx, f"ptr://blob/{oid}", max_tokens=500, cursor=cursor)
        assert res.ok and res.tokens <= 500
        parts.append(_body(res.text) if res.next else res.text)
        cursor, calls = res.next, calls + 1
        if cursor is None:
            break
        assert res.text.endswith(f"… more: python -m rat.ptr deref {res.ptr} --cursor {cursor}")
    assert "".join(parts) == data and calls > 10


def test_deref_bad_cursor(ctx):
    oid = ctx.store.put_blob("a\nb\n", "code")
    res = tools.deref(ctx, f"ptr://blob/{oid}", cursor="sha256:000000000000:1")
    assert not res.ok and res.detail["code"] == "BAD_PTR"


def test_peek_is_small(ctx):
    oid = ctx.store.put_blob("y" * 999 + "\n" + ("z" * 300 + "\n") * 3000, "code")
    res = tools.peek(ctx, f"ptr://blob/{oid}")
    assert res.ok and res.tokens <= 600 and "lines …" in res.text


def test_grep_blob_and_tree(ctx):
    a = ctx.store.put_blob("alpha\nneedle one\ngamma\nNeedle two\n", "code")
    b = ctx.store.put_blob("needle three\n", "text")
    sub = ctx.store.put_tree([("b.txt", "text", b)])
    tree = ctx.store.put_tree([("a.py", "code", a), ("docs", "tree", sub)])
    res = tools.grep(ctx, f"ptr://blob/{a}", "needle")
    assert res.text == "2:needle one"
    res = tools.grep(ctx, f"ptr://blob/{a}", "needle", ignore_case=True, context=1)
    assert res.text.splitlines() == ["1-alpha", "2:needle one", "3-gamma", "4:Needle two"]
    res = tools.grep(ctx, f"ptr://tree/{tree}", "needle")
    assert res.text.splitlines() == ["a.py:2:needle one", "docs/b.txt:1:needle three"]
    assert a in res.read and b in res.read
    res = tools.grep(ctx, f"ptr://tree/{tree}", "e", max_hits=2)
    assert res.text.endswith("(first 2 hits; more were cut)") and res.detail["cut"]
    assert tools.grep(ctx, f"ptr://blob/{a}", r"ne+dle \w+", regex=True).text == "2:needle one"


def test_ask_caches_by_blob_question_model(ctx, monkeypatch):
    calls = []

    def asker(model, prompt):
        calls.append((model, prompt))
        return f"answer {len(calls)}"

    ctx = ToolContext(ctx.workdir, ctx.store, asker=asker)
    oid = ctx.store.put_blob("the content\n", "text")
    first = tools.ask(ctx, f"ptr://blob/{oid}", "what?", model="m")
    again = tools.ask(ctx, f"ptr://blob/{oid}", "what?", model="m")
    assert len(calls) == 1 and "the content" in calls[0][1] and "what?" in calls[0][1]
    assert not first.detail["cached"] and again.detail["cached"] and again.text == "answer 1\n(cached)"
    tools.ask(ctx, f"ptr://blob/{oid}", "why?", model="m")
    assert len(calls) == 2
    other = ctx.store.put_blob("changed content\n", "text")
    tools.ask(ctx, f"ptr://blob/{other}", "what?", model="m")
    assert len(calls) == 3


def test_ask_without_model_is_no_model_error(ctx, monkeypatch):
    from rat import local_models

    monkeypatch.delenv("RAT_PTR_ASK_CLOUD", raising=False)
    monkeypatch.setattr(local_models, "model_ready", lambda m: (False, "Ollama daemon unavailable"))
    oid = ctx.store.put_blob("x\n", "text")
    res = tools.ask(ctx, f"ptr://blob/{oid}", "q", model="m")
    assert not res.ok and res.detail["code"] == "NO_MODEL" and "RAT_PTR_ASK_CLOUD=1" in res.text


def test_summary_becomes_the_card_summary(ctx):
    ctx = ToolContext(ctx.workdir, ctx.store, asker=lambda m, p: "A tiny test file.")
    oid = ctx.store.put_blob("x = 1\n", "code")
    assert tools.summary(ctx, f"ptr://blob/{oid}", model="m").ok
    assert '"A tiny test file."' in tools.card(ctx, f"ptr://blob/{oid}").text


def test_diff_blobs_and_changed_mode(ctx, tmp_path):
    a, b = ctx.store.put_blob("one\ntwo\n", "code"), ctx.store.put_blob("one\nthree\n", "code")
    res = tools.diff(ctx, f"ptr://blob/{a}", f"ptr://blob/{b}")
    assert "-two" in res.text and "+three" in res.text
    ctx.store.ref_set("task/t/out", a, None)
    assert tools.diff(ctx, f"ptr://ref/task/t/out@{a[:16]}", changed=True).detail["status"] == "fresh"
    ctx.store.ref_set("task/t/out", b, a)
    moved = tools.diff(ctx, f"ptr://ref/task/t/out@{a[:16]}", changed=True)
    assert moved.detail == {"status": "stale", "old_oid": a, "new_oid": b}
    repo = tmp_path / "repo"
    repo.mkdir()
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@t"]
    subprocess.run([*git, "init", "-q"], cwd=repo, check=True)
    (repo / "f.py").write_text("v1\n")
    subprocess.run([*git, "add", "."], cwd=repo, check=True)
    subprocess.run([*git, "commit", "-qm", "v1"], cwd=repo, check=True)
    sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, capture_output=True, text=True).stdout.strip()
    rctx = ToolContext(repo, ctx.store)
    assert tools.diff(rctx, f"ptr://repo/f.py@{sha}", changed=True).detail["status"] == "fresh"
    (repo / "f.py").write_text("v2\n")
    assert tools.diff(rctx, f"ptr://repo/f.py@{sha}", changed=True).detail["status"] == "stale"


def test_diff_trees_lists_entry_changes(ctx):
    x, y = ctx.store.put_blob("x", "code"), ctx.store.put_blob("y", "code")
    t1 = ctx.store.put_tree([("a", "code", x), ("b", "code", x)])
    t2 = ctx.store.put_tree([("a", "code", y), ("c", "code", x)])
    assert tools.diff(ctx, f"ptr://tree/{t1}", f"ptr://tree/{t2}").text.splitlines() == ["- b", "+ c", "~ a"]


def test_put_with_ref_and_expected_old(ctx):
    first = tools.put(ctx, "v1", "text", ref="task/t/out", expected_old="-")
    assert first.ok and first.text.startswith("[ptr://blob/sha256:") and "ref task/t/out" in first.text
    again = tools.put(ctx, "v2", "text", ref="task/t/out", expected_old="-")
    assert not again.ok and again.detail["code"] == "CAS_MISMATCH" and again.detail["current"] == first.oid
    assert again.oid and again.oid != first.oid
    assert tools.put(ctx, "v2", "text", ref="task/t/out", expected_old=first.oid).ok


def test_set_ref_outside_write_namespace_is_denied(ctx):
    oid = ctx.store.put_blob("x", "code")
    limited = ToolContext(ctx.workdir, ctx.store, write_ns=("tree/t1/",))
    res = tools.set_ref(limited, "tree/t2/out", oid, expected_old=None)
    assert not res.ok and res.detail["code"] == "DENIED"
    assert tools.set_ref(limited, "tree/t1/out", oid, expected_old=None).ok


def test_read_lists_oids_actually_read(ctx):
    base = ctx.store.put_blob("a\nb\nc\n", "code")
    res = tools.deref(ctx, f"ptr://blob/{base}#L2-2")
    assert res.text == "b\n" and res.read == [res.oid, base] and res.oid != base


def test_deref_tree_lists_cards(ctx):
    leaf = ctx.store.put_blob("hello\n", "text", title="greeting")
    tree = ctx.store.put_tree([("hi.txt", "text", leaf)])
    res = tools.deref(ctx, f"ptr://tree/{tree}")
    assert res.text.startswith("hi.txt  [ptr://tree/") and '"greeting"' in res.text


def test_tools_take_no_terminal_io():
    src = Path(tools.__file__).read_text() + Path(tools.__file__).with_name("api.py").read_text()
    for banned in ("print(", "sys.stdin", "sys.exit", "input(", "sys.argv"):
        assert banned not in src
