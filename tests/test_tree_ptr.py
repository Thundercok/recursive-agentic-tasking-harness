"""/tree with pointers (RAT_PTR=1): briefs, reports, the staleness gate and the rebase rule, with fake agents that
write real files in real worktrees (tests/test_tree_parallel.py's Steps)."""
from __future__ import annotations

import json
import time

import pytest

from rat.graph import Node
from rat.ptr import api, summaries, view
from rat.ptr.contract import load_report
from rat.ptr.objects import ObjectStore
from rat.ptr.resolve import resolve
from rat.tree import TreeRun, leaf_prompt, load_tree, new_tree, pointer_rows
from tests.test_tree import leaf
from tests.test_tree_parallel import Steps, git


@pytest.fixture
def repo(tmp_path, monkeypatch):
    r = tmp_path / "repo"
    r.mkdir()
    git(r, "init", "-q", "-b", "main")
    git(r, "config", "user.name", "t")
    git(r, "config", "user.email", "t@t")
    (r / "a.py").write_text("a1\n")
    (r / "b.py").write_text("b1\n")
    git(r, "add", "-A")
    git(r, "commit", "-qm", "init")
    monkeypatch.setenv("RAT_PTR", "1")
    monkeypatch.setattr(summaries, "_asker", lambda ctx, timeout: None)  # never a real model call: the fallback
    for name in ("RAT_PTR_STORE", "RAT_PTR_NS", "RAT_PTR_REBASE", "RAT_PTR_WORKDIR"):
        monkeypatch.delenv(name, raising=False)
    return r


def tool(name, args, folder):
    ctx = api.context_from_env(folder)
    try:
        out = api.call_tool(name, args, ctx)
    finally:
        ctx.store.close()
    assert out.ok, out.text
    return out


def store_of(repo):
    return ObjectStore.for_workdir(repo)


def report_of(repo, node):
    with store_of(repo) as s:
        return load_report(s, f"tree/{node.report.split('/')[4]}/{node.id}")


EXPECTED_B = """You are doing one step of a larger task. Do only this step.
Overall goal (for orientation): the goal
Your step: do b
Files for this step: b.py
Already done before you:
- a: do a -> changed a.py +1 -0
Your last attempt failed with:
E boom
Done means this command exits 0: pytest -q
Do not use `git stash`: its entries are the user's."""


def test_flag_off_leaf_prompt_byte_identical(tmp_path, monkeypatch):
    monkeypatch.delenv("RAT_PTR", raising=False)
    t = new_tree("the goal", tmp_path)
    a = Node(id="a", goal="do a", files=["a.py"], no_check="x", diff_stat="a.py +1 -0")
    b = Node(id="b", goal="do b", files=["b.py"], depends_on=["a"], check="pytest -q", error_lines=["E boom"])
    t.nodes = [a, b]
    assert leaf_prompt(t, b) == EXPECTED_B
    assert TreeRun(t, None, tmp_path / "state")._ptr is None  # type: ignore[arg-type]


def test_flag_off_tree_makes_no_store_and_no_reports(repo, monkeypatch):
    monkeypatch.delenv("RAT_PTR")
    s = Steps(repo, [leaf("a", files=["a.py"])], {"a": lambda f, n: (f / "a.py").write_text("a2\n") and None})
    t = s.run()
    assert t.status == "done" and t.nodes[0].report == "" and not (repo / ".rat").exists()
    assert "[BRIEF" not in s.prompts["leaf:a"][0]


def test_leaf_prompt_has_brief_with_dependency_report_cards(repo):
    s = Steps(repo, [leaf("a", files=["a.py"]), leaf("b", files=["b.py"], deps=["a"])],
              {"a": lambda f, n: (f / "a.py").write_text("a2\n") and None})
    t = s.run()
    assert t.status == "done", t.reason
    prompt = s.prompts["leaf:b"][0]
    assert f"[BRIEF tree/{t.id}/b · root git-tree:" in prompt and "[/BRIEF]" in prompt
    assert f"ptr://ref/tree/{t.id}/a/report@sha256:" in prompt and "why: done before you" in prompt
    assert "ptr://repo/b.py@" in prompt and "Already done before you" not in prompt
    assert "python -m rat.ptr report --summary" in prompt


def test_each_leaf_gets_report_with_patch_log_trace_and_read_set(repo):
    def a(folder, n):
        tool("deref", {"ptr": "ptr://repo/b.py@wt"}, folder)
        (folder / "a.py").write_text("a2\n")
    s = Steps(repo, [leaf("a", files=["a.py"], check="true")], {"a": a})
    t = s.run()
    node = t.nodes[0]
    with store_of(repo) as st:
        assert resolve(st, node.report).kind == "json" and resolve(st, node.brief).kind == "json"
        rep = load_report(st, f"tree/{t.id}/a")
        assert [o.kind for o in rep.outputs] == ["patch", "log", "text"]
        assert "a2" in resolve(st, rep.outputs[0].ptr).data.decode()
        trace = [json.loads(line) for line in resolve(st, rep.trace).data.decode().splitlines()]
    assert any(r.get("prompt") == s.prompts["leaf:a"][0] for r in trace)
    assert any(r.get("event", {}).get("kind") == "node_start" for r in trace)
    assert [(e.source, e.path) for e in rep.read_set] == [("deref", "b.py"), ("declared", "a.py"), ("changed", "a.py")]
    assert rep.status == "done" and rep.summary_by in ("model", "fallback") and rep.deref_tokens > 0
    assert rep.base_root.startswith("git-tree:") and rep.end_root.startswith("git-tree:")
    assert node.stale == "fresh"


def test_agent_report_draft_becomes_summary_by_agent(repo):
    def a(folder, n):
        (folder / "a.py").write_text("a2\n")
        tool("report", {"summary": "changed a to a2"}, folder)
    t = Steps(repo, [leaf("a", files=["a.py"])], {"a": a}).run()
    rep = report_of(repo, t.nodes[0])
    assert (rep.summary, rep.summary_by) == ("changed a to a2", "agent")


def wait_for(fp, text, secs=10.0):
    end = time.time() + secs
    while time.time() < end and fp.read_text() != text:
        time.sleep(0.05)
    assert fp.read_text() == text


def racing(repo, b_reads):
    """a changes a.py and merges while b runs; b reads a.py (or not) first."""
    def a(folder, n):
        (folder / "a.py").write_text("a2\n")

    def b(folder, n):
        if b_reads:
            tool("deref", {"ptr": "ptr://repo/a.py@wt"}, folder)
        if n == 1:
            wait_for(repo / "a.py", "a2\n")
        (folder / "b.py").write_text(f"b{n + 1}\n")
    return Steps(repo, [leaf("a", files=["a.py"]), leaf("b", files=["b.py"])], {"a": a, "b": b})


def test_sibling_edit_to_a_read_file_triggers_one_rebase(repo):
    s = racing(repo, b_reads=True)
    t = s.run()
    b = t.nodes[1]
    assert t.status == "done", t.reason
    assert (b.status, b.attempts, b.replans) == ("done", 2, 1)
    assert (repo / "b.py").read_text() == "b3\n" and (repo / "a.py").read_text() == "a2\n"
    second = s.prompts["leaf:b"][1]
    assert "why: changed after you read it" in second and "why: your previous attempt" in second
    assert "rebase: files you read changed" in second
    assert any(e["kind"] == "ptr_rebase" and e["node"] == "b" for e in s.events)
    with store_of(repo) as st:
        kinds = [json.loads(line)["type"] for line in (st.root / "events.jsonl").read_text().splitlines()]
    assert "rebase" in kinds and kinds.count("stale") >= 3


def test_sibling_edit_elsewhere_merges_normally(repo):
    t = racing(repo, b_reads=False).run()
    b = t.nodes[1]
    assert (b.status, b.attempts, b.replans) == ("done", 1, 0)
    assert b.stale == "stale_irrelevant: a.py"


def test_rebase_disabled_only_warns(repo, monkeypatch):
    monkeypatch.setenv("RAT_PTR_REBASE", "0")
    s = racing(repo, b_reads=True)
    t = s.run()
    b = t.nodes[1]
    assert (b.status, b.attempts, b.replans) == ("done", 1, 0)
    assert b.stale == "stale_relevant: a.py"
    assert any(e["kind"] == "ptr_stale" and "a.py changed after it read them" in e["detail"] for e in s.events)


def test_group_and_root_reports_link_children(repo):
    put = lambda name: lambda f, n: (f / name).write_text("x\n") and None
    s = Steps(repo, [leaf("g", children=[leaf("c1", files=["c1.txt"]), leaf("c2", files=["c2.txt"])]),
                     leaf("d", files=["d.txt"])], {"c1": put("c1.txt"), "c2": put("c2.txt"), "d": put("d.txt")})
    t = s.run()
    assert t.status == "done", t.reason
    nodes = {n.id: n for n in t.nodes}
    with store_of(repo) as st:
        group = load_report(st, f"tree/{t.id}/g")
        root = load_report(st, f"tree/{t.id}/root")
        assert [o.ptr for o in group.outputs] == [nodes["c1"].report, nodes["c2"].report]
        assert [o.ptr for o in root.outputs[:2]] == [nodes["g"].report, nodes["d"].report]
        assert root.outputs[2].kind == "log" and t.root.report.startswith(f"ptr://ref/tree/{t.id}/root/report@")
        assert resolve(st, group.trace).kind == "tree"


def test_resume_keeps_reports(repo):
    s = Steps(repo, [leaf("a", files=["a.py"])], {"a": lambda f, n: (f / "a.py").write_text("a2\n") and None})
    t = s.run()
    again = load_tree(s.state, t.id)
    assert [n.report for n in again.nodes] == [n.report for n in t.nodes] and again.nodes[0].report
    with store_of(repo) as st:
        assert resolve(st, again.nodes[0].report).kind == "json"


def test_pointer_view_draws_the_report_tree(repo, monkeypatch):
    t = racing(repo, b_reads=True).run()
    plain = pointer_rows(t, color=False)
    text = "\n".join(plain)
    assert plain[0] == "" and plain[1].startswith(f"◆ pointers · tree {t.id} · done · ptr://ref/tree/{t.id}/root/report")
    assert plain[2].startswith("root ") and "✓ done" in plain[2]
    assert "├── a " in text and "└── trace" in text and "│   ├── ↻ rebased" in text and "\x1b[" not in text
    assert "1 rebase" in plain[-1] and plain[-3].startswith("─")
    assert all(len(line) <= 160 for line in plain)
    monkeypatch.setattr(view, "_TONE", {k: f"<{k}>" for k in view._TONE})  # rat.style is empty under NO_COLOR
    monkeypatch.setattr(view.style, "RESET", "</>")
    colored = "\n".join(pointer_rows(t, color=True))
    assert "<green>✓ done" in colored and "<faint>├── </>" in colored and "<yellow>" not in text
    monkeypatch.setenv("NO_COLOR", "1")
    assert not view.use_color()
    monkeypatch.delenv("RAT_PTR")
    assert pointer_rows(t) == []


def test_ptr_report_script_counts_a_run(repo):
    import subprocess
    import sys

    racing(repo, b_reads=True).run()
    script = __import__("pathlib").Path(__file__).resolve().parent.parent / "tools" / "ptr_report.py"
    out = subprocess.run([sys.executable, str(script), "--workdir", str(repo)], capture_output=True, text=True, check=True)
    assert "summary cache:" in out.stdout and "rebases: passed 1" in out.stdout and "stale_relevant 1" in out.stdout
    assert "unique =" in out.stdout
