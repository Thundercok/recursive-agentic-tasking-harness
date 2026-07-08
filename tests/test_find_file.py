"""/f: fuzzy-find any project file and open it in $EDITOR, without leaving Agent-P."""
from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from agent_p_core.commands import find_file
from agent_p_core.commands.find_file import pick_file, project_files


def _touch(root: Path, *rels: str) -> None:
    for rel in rels:
        fp = root / rel
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_text("x\n")


def test_git_project_lists_tracked_and_new_files_but_not_ignored(tmp_path: Path) -> None:
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    _touch(tmp_path, "src/a.py", "new.md", "build/out.bin", ".env")
    (tmp_path / ".gitignore").write_text("build/\n.env\n")
    subprocess.run(["git", "add", "src/a.py"], cwd=tmp_path, check=True)
    assert sorted(project_files(tmp_path)) == [".gitignore", "new.md", "src/a.py"]


def test_plain_folder_skips_tool_dirs(tmp_path: Path) -> None:
    _touch(tmp_path, "a.py", "node_modules/x.js", ".venv/lib/y.py", "pkg/__pycache__/z.pyc", "pkg/b.py")
    assert sorted(project_files(tmp_path)) == ["a.py", "pkg/b.py"]


def test_without_fzf_a_single_match_is_picked(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(find_file.shutil, "which", lambda _b: None)
    assert pick_file(["agent_p_core/engine.py", "agent_p_core/store.py"], "engine", tmp_path) == "agent_p_core/engine.py"


def test_without_fzf_many_matches_ask_by_number(monkeypatch, tmp_path, capsys) -> None:
    monkeypatch.setattr(find_file.shutil, "which", lambda _b: None)
    monkeypatch.setattr("builtins.input", lambda _p="": "2")
    assert pick_file(["a/core.py", "b/core.py"], "core", tmp_path) == "b/core.py"
    assert "a/core.py" in capsys.readouterr().out


def test_fzf_gets_the_query_and_returns_the_pick(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(find_file.shutil, "which", lambda b: f"/bin/{b}" if b == "fzf" else None)
    seen: dict = {}

    def fake_run(cmd, **kw):
        seen["cmd"], seen["input"] = cmd, kw.get("input")
        return subprocess.CompletedProcess(cmd, 0, stdout="agent_p_core/engine.py\n")

    monkeypatch.setattr(find_file.subprocess, "run", fake_run)
    assert pick_file(["agent_p_core/engine.py", "x.py"], "eng", tmp_path) == "agent_p_core/engine.py"
    assert seen["cmd"][0] == "fzf" and "--query=eng" in seen["cmd"] and "--select-1" in seen["cmd"]
    assert seen["input"] == "agent_p_core/engine.py\nx.py"


def test_fzf_cancel_returns_none(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(find_file.shutil, "which", lambda b: "/bin/fzf")
    monkeypatch.setattr(find_file.subprocess, "run",
                        lambda cmd, **kw: subprocess.CompletedProcess(cmd, 130, stdout=""))
    assert pick_file(["a.py"], "", tmp_path) is None


def test_slash_f_opens_the_pick(monkeypatch, tmp_path) -> None:
    from rich.console import Console

    from agent_p_core.commands import CommandContext, dispatch_command
    from agent_p_core.config import WakeupConfig
    from agent_p_core.engine import WakeupEngine
    from agent_p_core.runtime import ExecutionManager
    from agent_p_core.session import SessionManager
    from agent_p_core.ui import ShellEventView

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    proj = tmp_path / "proj"
    _touch(proj, "agent_p_core/engine.py")
    ctx = CommandContext(eng, sm, rt, ShellEventView(eng, sm, rt), Console(), proj, "c1")
    monkeypatch.setattr(find_file, "pick_file", lambda files, query, cwd: files[0] if query == "eng" else None)
    opened: list = []
    monkeypatch.setattr(find_file, "run_open", lambda target, diff, cwd: opened.append((target, cwd)))
    dispatch_command("/f eng", ctx)
    assert opened == [("agent_p_core/engine.py", proj)]
