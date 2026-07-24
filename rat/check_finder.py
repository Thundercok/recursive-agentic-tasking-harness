"""The check a project already has: its tests and lint, read from its files. Nothing is run or installed here."""
from __future__ import annotations

import json
import os
import re
import shutil
from pathlib import Path

_LOCKS = (("bun.lock", "bun"), ("bun.lockb", "bun"), ("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"))
_OWN_SCRIPTS = ("scripts/check.sh", "tools/check.sh")  # a project's own full check
_NATIVE = (("Cargo.toml", "cargo test"), ("go.mod", "go test ./..."), ("Package.swift", "swift test"))


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _python(root: Path) -> list[str]:
    tests = (
        (root / "pytest.ini").is_file()
        or "[tool.pytest" in _read(root / "pyproject.toml")
        or any((root / "tests").glob("test_*.py"))
    )
    if not tests:
        return []
    if (root / "uv.lock").is_file():
        return ["uv run --no-sync python -m pytest -q"]
    if (root / ".venv/bin/python").exists():
        return [".venv/bin/python -m pytest -q"]
    return []


def _node(root: Path) -> list[str]:
    try:
        scripts = json.loads(_read(root / "package.json")).get("scripts")
    except (ValueError, AttributeError):
        return []
    if not isinstance(scripts, dict):
        return []
    runner = next((tool for lock, tool in _LOCKS if (root / lock).is_file()), "npm")
    return [f"{runner} run {name}" for name in ("lint", "test")
            if scripts.get(name) and "no test specified" not in str(scripts[name])]


def find_check(workdir: Path) -> str | None:
    """One shell command that runs every check found in `workdir`, or None."""
    found = _python(workdir) + _node(workdir) + [cmd for name, cmd in _NATIVE if (workdir / name).is_file()]
    if not found and re.search(r"^test\s*:", _read(workdir / "Makefile"), re.M):
        found = ["make test"]
    return " && ".join(found) or None


def runnable_check(workdir: Path) -> str | None:
    """The check RAT may start by itself: the project's own check script, else `find_check` when every program it
    starts with is installed. None otherwise."""
    for script in _OWN_SCRIPTS:
        if _is_program(workdir / script):
            return f"./{script}"
    cmd = find_check(workdir)
    if not cmd:
        return None
    programs = [part.split()[0] for part in cmd.split("&&")]
    return cmd if all(_is_program(workdir / p) if "/" in p else shutil.which(p) for p in programs) else None


def _is_program(path: Path) -> bool:
    return path.is_file() and os.access(path, os.X_OK)
