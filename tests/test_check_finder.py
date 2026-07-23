"""check_finder: the check RAT proposes for a project that has none, and how the answer is kept."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from rat.check_finder import find_check
from rat.commands.cmd_changes import _cmd_check
from rat.config import WakeupConfig
from rat.store import WorkspaceStore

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
