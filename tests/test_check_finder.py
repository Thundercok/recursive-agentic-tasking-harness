"""check_finder: the check RAT proposes for a project that has none, and how the answer is kept."""
from __future__ import annotations

import os
import re
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from rat.check_finder import find_check, runnable_check
from rat.commands.cmd_changes import _cmd_check
from rat.config import WakeupConfig
from rat.store import WorkspaceStore, project_slug

UV = "uv run --no-sync python -m pytest -q"


def _fill(root: Path, files: dict[str, str]) -> Path:
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    return root


@pytest.mark.parametrize("files, want", [
    ({"pytest.ini": "", "uv.lock": ""}, UV),
    ({"tests/test_a.py": "", ".venv/bin/python": ""}, ".venv/bin/python -m pytest -q"),
    ({"pyproject.toml": "[tool.pytest.ini_options]\n", "uv.lock": ""}, UV),
    ({"tests/test_a.py": ""}, None),  # no environment to run it in
    ({"pyproject.toml": "[project]\nname='x'\n", "uv.lock": ""}, None),  # no tests
    ({"package.json": '{"scripts": {"lint": "tsc", "test": "vitest run"}}', "bun.lock": ""},
     "bun run lint && bun run test"),
    ({"package.json": '{"scripts": {"test": "jest"}}', "pnpm-lock.yaml": ""}, "pnpm run test"),
    ({"package.json": '{"scripts": {"test": "jest"}}', "yarn.lock": ""}, "yarn run test"),
    ({"package.json": '{"scripts": {"test": "jest"}}'}, "npm run test"),
    ({"package.json": '{"scripts": {"test": "echo \\"Error: no test specified\\" && exit 1"}}'}, None),
    ({"package.json": "not json"}, None),
    ({"package.json": '{"scripts": ["test"]}'}, None),
    ({"Cargo.toml": ""}, "cargo test"),
    ({"go.mod": ""}, "go test ./..."),
    ({"Package.swift": ""}, "swift test"),
    ({"Makefile": "test:\n\ttrue\n"}, "make test"),
    ({"Makefile": "build:\n\ttrue\n"}, None),
    ({"Cargo.toml": "", "Makefile": "test:\n\tcargo test\n"}, "cargo test"),  # the Makefile only when nothing else matched
    ({"pytest.ini": "", "uv.lock": "", "package.json": '{"scripts": {"lint": "tsc"}}'}, f"{UV} && npm run lint"),
    ({}, None),
])
def test_find_check(tmp_path, files, want):
    assert find_check(_fill(tmp_path, files)) == want


def _tool(folder: Path, name: str) -> None:
    folder.mkdir(exist_ok=True)
    (folder / name).write_text("#!/bin/sh\n")
    (folder / name).chmod(0o755)


def test_runnable_check_requires_installed_binary(tmp_path, monkeypatch):
    repo = _fill(tmp_path / "r", {"Cargo.toml": "", "package.json": '{"scripts": {"test": "jest"}}'})
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    _tool(tmp_path / "bin", "npm")
    assert runnable_check(repo) is None  # every part must be there
    _tool(tmp_path / "bin", "cargo")
    assert runnable_check(repo) == "npm run test && cargo test"
    assert runnable_check(tmp_path / "bin") is None


def test_runnable_check_wants_an_executable_project_file(tmp_path):
    repo = _fill(tmp_path, {"pytest.ini": "", ".venv/bin/python": ""})
    assert runnable_check(repo) is None
    (repo / ".venv/bin/python").chmod(0o755)
    assert runnable_check(repo) == ".venv/bin/python -m pytest -q"


@pytest.mark.parametrize("script", ["scripts/check.sh", "tools/check.sh"])
def test_the_projects_own_check_script_comes_first(tmp_path, monkeypatch, script):
    repo = _fill(tmp_path / "r", {"package.json": '{"scripts": {"test": "jest"}}', script: "#!/bin/sh\n"})
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    _tool(tmp_path / "bin", "npm")
    assert runnable_check(repo) == "npm run test"  # not executable: not meant to be run like that
    (repo / script).chmod(0o755)
    assert runnable_check(repo) == f"./{script}"
    assert find_check(repo) == "npm run test"


@pytest.fixture
def ctx(tmp_path):
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "proj"
    proj.mkdir()
    return SimpleNamespace(cwd=proj, engine=SimpleNamespace(store=store))


def test_off_is_remembered_and_a_command_undoes_it(ctx):
    store = ctx.engine.store
    assert not store.check_is_off(ctx.cwd)
    _cmd_check("/check off", ctx)
    assert store.check_is_off(ctx.cwd)
    _cmd_check("/check make test", ctx)
    assert store.get_check_cmd(ctx.cwd) == "make test" and not store.check_is_off(ctx.cwd)


def test_check_yes_sets_the_found_command(ctx):
    _fill(ctx.cwd, {"Cargo.toml": ""})
    _cmd_check("/check yes", ctx)
    assert ctx.engine.store.get_check_cmd(ctx.cwd) == "cargo test"


def test_check_yes_with_nothing_found_says_so(ctx, capsys):
    _cmd_check("/check yes", ctx)
    assert ctx.engine.store.get_check_cmd(ctx.cwd) is None
    assert "found no check" in capsys.readouterr().out


def test_check_without_argument_shows_the_found_command(ctx, capsys):
    _fill(ctx.cwd, {"Cargo.toml": ""})
    _cmd_check("/check", ctx)
    out = capsys.readouterr().out
    assert "cargo test" in out and "/check yes" in out


# ── /check all: every project used lately, in one list ───────────────────────

@pytest.fixture
def many(ctx, tmp_path, monkeypatch):
    """Projects with one chat each, `days` old. The catalog of the real machine is left out."""
    monkeypatch.setattr("rat.commands.helpers._CATALOG", tmp_path / "no_catalog.json")
    monkeypatch.setenv("COLUMNS", "80")
    ctx.sessions = SimpleNamespace(state=None)
    store = ctx.engine.store

    def add(name: str, files: dict[str, str], days: float = 1) -> Path:
        root = tmp_path / name
        root.mkdir(exist_ok=True)
        _fill(root, files)
        chat = store.cfg.sessions_dir / project_slug(root) / "default.jsonl"
        chat.parent.mkdir(parents=True)
        chat.write_text("{}\n")
        then = time.time() - days * 86400
        os.utime(chat, (then, then))
        store.add_project(root, store.load_state())
        return root

    ctx.add = add
    add("proj", {})  # the folder the shell is in
    return ctx


def _rows(capsys) -> list[str]:
    out = re.sub(r"\033\[[0-9;]*m", "", capsys.readouterr().out)
    return [ln for ln in out.splitlines() if ln.strip()]


def test_check_all_lists_active_projects_and_runs_nothing(many, capsys):
    store = many.engine.store
    has = many.add("has", {})
    store.set_check_cmd(has, "touch ran")
    finds = many.add("finds", {"Cargo.toml": ""})
    many.add("stale", {"Cargo.toml": ""}, days=31)
    _cmd_check("/check all", many)
    rows = _rows(capsys)
    assert [r.split()[:3] for r in rows[:3]] == [["1", "finds", "found"], ["2", "has", "set"], ["3", "proj", "none"]]
    assert "cargo test" in rows[0] and "touch ran" in rows[1]
    assert "/check yes 1" in rows[3] and "/check off 1" in rows[3] and len(rows) == 4
    assert all(len(r) < 80 for r in rows)
    assert not (has / "ran").exists() and store.get_check_cmd(finds) is None  # nothing ran, nothing was set
    assert store.load_last_check(has) is None


def test_a_project_that_said_off_is_not_asked_again(many, capsys):
    many.engine.store.set_check_off(many.add("quiet", {"Cargo.toml": ""}))
    _cmd_check("/check all", many)
    rows = _rows(capsys)
    assert rows[1].split() == ["2", "quiet", "off"] and len(rows) == 2


def test_a_long_name_and_a_long_command_keep_each_row_on_one_line(many, capsys):
    many.add("a-project-with-a-very-long-name-indeed", {"pytest.ini": "", "uv.lock": "",
                                                       "package.json": '{"scripts": {"lint": "tsc", "test": "jest"}}'})
    _cmd_check("/check all", many)
    assert all(len(r) < 80 for r in _rows(capsys))


def test_yes_and_off_with_a_number_answer_for_that_project(many, capsys):
    store = many.engine.store
    a, b = many.add("a", {"Cargo.toml": ""}), many.add("b", {"go.mod": ""})
    _cmd_check("/check yes 1", many)
    _cmd_check("/check off 2", many)
    out = capsys.readouterr().out
    assert store.get_check_cmd(a) == "cargo test" and store.check_is_off(b)
    assert "a" in out and "cargo test" in out and "b" in out
    assert store.get_check_cmd(many.cwd) is None and not store.check_is_off(many.cwd)


@pytest.mark.parametrize("line, said", [("/check yes 9", "no project 9"), ("/check yes 1", "found no check")])
def test_a_number_that_cannot_be_answered_says_so(many, capsys, line, said):
    _cmd_check(line, many)
    assert said in capsys.readouterr().out and many.engine.store.get_check_cmd(many.cwd) is None
