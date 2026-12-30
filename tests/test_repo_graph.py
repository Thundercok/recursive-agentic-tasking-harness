"""The graph of a project: its parts and files, when each was last changed, and what each part is for."""
from __future__ import annotations

import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

from rat import repo_graph
from rat.config import WakeupConfig
from rat.store import WorkspaceStore


def _repo(tmp: Path) -> Path:
    root = tmp / "app"
    for name, text in {
        "README.md": "# app\nCounts sheep.\n", "core/a/x.py": '"""Counts sheep. Second sentence."""\n', "core/b/y.py": "y = 1\n", "core/c/z.py": "z = 1\n",
        "docs/guide.md": "# Guide\n", "archive/old.py": "o = 1\n", "node_modules/m.js": "1\n",
    }.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    commit(root, "First", 1_700_000_000)
    (root / "docs/guide.md").write_text("# Guide\nmore\n")
    commit(root, "Docs: say more", 1_700_001_000)
    return root


def commit(root: Path, subject: str, at: int) -> None:
    env = {**os.environ, "GIT_AUTHOR_DATE": f"{at} +0000", "GIT_COMMITTER_DATE": f"{at} +0000"}
    git = ["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@example.com"]
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    subprocess.run([*git, "add", "-A"], check=True)
    subprocess.run([*git, "commit", "-qm", subject], check=True, env=env)


def _store(tmp: Path) -> WorkspaceStore:
    return WorkspaceStore(WakeupConfig(state_dir=tmp / "state"))


def test_the_parts_are_the_folders_and_a_folder_of_folders_opens(tmp_path):
    g = repo_graph.repo_graph(_store(tmp_path), _repo(tmp_path))
    parts = {p["id"]: p for p in g["parts"]}
    assert set(parts) == {"", "core", "core/a", "core/b", "core/c", "docs"}  # not the archive, nor what npm put there
    assert parts["core/a"]["parent"] == "core" and parts["docs"]["parent"] == "" and parts[""]["parent"] is None
    assert parts["docs"]["files"] == [["docs/guide.md", 1_700_001_000, 0, "Guide"]]
    assert parts["docs"]["last"] == {"subject": "Docs: say more", "at": 1_700_001_000}
    assert parts["core/a"]["last"]["subject"] == ""  # its commit touched every part, so it says nothing about this one
    assert parts["core/a"]["last"]["at"] == 1_700_000_000


def test_every_file_of_a_big_part_is_there_the_latest_first(tmp_path):
    root = _repo(tmp_path)
    for i in range(90):
        (root / f"docs/p{i}.md").write_text("x")
    commit(root, "Many", 1_700_002_000)
    docs = next(p for p in repo_graph.repo_graph(_store(tmp_path), root)["parts"] if p["id"] == "docs")
    assert docs["fileCount"] == 91 and len(docs["files"]) == 91
    assert docs["files"][-1][0] == "docs/guide.md"  # changed before all the others


def test_the_explanation_is_asked_once_and_kept(tmp_path):
    root, store, asked = _repo(tmp_path), _store(tmp_path), []

    def ask(prompt: str) -> str:
        asked.append(prompt)
        return 'Here:\n```json\n{"project": "Đếm cừu.", "parts": {"core/a": "Đếm từng con cừu", "nope": "x", "docs": 3}}\n```'

    assert repo_graph.explain(store, root, "vi-VN", ask)["parts"] == {"core/a": "Đếm từng con cừu"}
    assert "Counts sheep." in asked[0] and "Second sentence" not in asked[0] and "vi-VN" in asked[0]
    repo_graph.explain(store, root, "vi-VN", ask)
    assert len(asked) == 1
    g = repo_graph.repo_graph(store, root)
    assert g["about"] == "Đếm cừu." and next(p for p in g["parts"] if p["id"] == "core/a")["about"] == "Đếm từng con cừu"


def test_an_answer_that_is_no_explanation_is_not_kept(tmp_path):
    root, store = _repo(tmp_path), _store(tmp_path)
    assert repo_graph.explain(store, root, "en", lambda _p: "Sorry, I cannot.") == {}
    assert repo_graph.repo_graph(store, root)["about"] == ""


def test_the_model_is_the_cheapest_and_sees_no_folder(tmp_path):
    calls = []
    engine = SimpleNamespace(execute_once=lambda agent, prompt, workdir, **kw: calls.append((agent, list(Path(workdir).iterdir()), kw)) or SimpleNamespace(response_text="{}"))
    repo_graph.ask_cheap(engine)("hi")
    assert calls == [("agy-cheap", [], {"use_worktree": False, "mode": "ask"})]


def test_going_into_a_file_shows_its_classes_and_their_methods(tmp_path):
    root = _repo(tmp_path)
    (root / "core/a/x.py").write_text('class Flock:\n    """Sheep. Many."""\n    def __init__(self): ...\n    def count(self): ...\n\ndef go(): ...\n')
    (root / "docs/guide.md").write_text("# G\n## First *part*\ntext\n## Second\n")
    got = repo_graph.inside_file(root, "core/a/x.py")
    assert [(n["id"], n["parent"], n["about"]) for n in got] == [
        ("core/a/x.py#Flock", "core/a/x.py", "Sheep."), ("core/a/x.py#Flock#count", "core/a/x.py#Flock", ""), ("core/a/x.py#go", "core/a/x.py", "")]
    assert [n["label"] for n in repo_graph.inside_file(root, "docs/guide.md")] == ["First part", "Second"]
    part = next(p for p in repo_graph.repo_graph(_store(tmp_path), root)["parts"] if p["id"] == "core/a")
    assert part["files"][0][2] == 2  # the class and the function


def test_nothing_outside_the_project_can_be_read(tmp_path):
    root = _repo(tmp_path)
    (tmp_path / "secret.py").write_text("def key(): ...\n")
    assert repo_graph.inside_file(root, "../secret.py") == [] and repo_graph.inside_file(root, str(tmp_path / "secret.py")) == []


def test_a_file_changed_just_now_counts_before_it_is_committed(tmp_path):
    root = _repo(tmp_path)
    (root / "core/b/y.py").write_text("y = 2\n")
    part = next(p for p in repo_graph.repo_graph(_store(tmp_path), root)["parts"] if p["id"] == "core/b")
    assert part["files"][0][1] > 1_700_002_000 and part["last"]["at"] == part["files"][0][1]


def test_repo_graph_extracts_python_and_ts_import_links(tmp_path):
    root = _repo(tmp_path)
    (root / "core/a/x.py").write_text("from core.b import y\nfrom ..c import z\n")
    (root / "src").mkdir()
    (root / "src/app.tsx").write_text("import { util } from './util';\n")
    (root / "src/util.ts").write_text("export const util = 1;\n")
    commit(root, "add imports", 1_700_002_000)
    g = repo_graph.repo_graph(_store(tmp_path), root)
    links = [tuple(e) for e in g["links"]]
    assert ("core/a/x.py", "core/b/y.py") in links
    assert ("core/a/x.py", "core/c/z.py") in links
    assert ("src/app.tsx", "src/util.ts") in links


def test_two_parts_of_the_same_name_can_be_told_apart(tmp_path):
    root = _repo(tmp_path)
    (root / "a").mkdir()
    (root / "a" / "k.py").write_text("k = 1\n")
    commit(root, "Another a", 1_700_002_000)
    labels = {p["id"]: p["label"] for p in repo_graph.repo_graph(_store(tmp_path), root)["parts"]}
    assert labels["a"] == "A" and labels["core/a"] == "core/a" and labels["core/b"] == "B"


def test_a_file_is_parsed_again_only_when_it_changed(tmp_path, monkeypatch):
    import subprocess as sp

    from rat import repo_graph as g
    from rat.config import WakeupConfig
    from rat.store import WorkspaceStore

    root = tmp_path / "proj"
    (root / "pkg").mkdir(parents=True)
    (root / "pkg" / "__init__.py").write_text("")
    (root / "pkg" / "a.py").write_text("from pkg import b\n")
    (root / "pkg" / "b.py").write_text("import os\n")
    sp.run(["git", "init", "-q"], cwd=root, check=True)
    sp.run(["git", "add", "."], cwd=root, check=True)
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    parsed: list[str] = []
    real = g._py_imports
    monkeypatch.setattr(g, "_py_imports", lambda text: parsed.append(text) or real(text))
    first = g.repo_graph(store, root)["links"]
    assert ["pkg/a.py", "pkg/b.py"] in first and len(parsed) == 2  # the empty __init__.py has nothing to parse
    parsed.clear()
    assert g.repo_graph(store, root)["links"] == first and parsed == []
    (root / "pkg" / "b.py").write_text("from pkg import a\n")
    assert ["pkg/b.py", "pkg/a.py"] in g.repo_graph(store, root)["links"] and len(parsed) == 1
