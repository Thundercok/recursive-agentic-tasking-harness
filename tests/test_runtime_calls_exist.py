"""Every `ctx.runtime.<name>` the code uses exists on the real runtime: tests that use a stand-in cannot see a removed one."""
from __future__ import annotations

import ast
from pathlib import Path

from rat import runtime

REPO = Path(__file__).resolve().parents[1]


def test_the_shell_and_commands_only_use_what_the_runtime_has() -> None:
    tree = ast.parse((REPO / "rat/runtime.py").read_text(encoding="utf-8"))
    has = set(dir(runtime.ExecutionManager)) | {
        n.attr for n in ast.walk(tree)
        if isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Store) and ast.unparse(n.value) == "self"
    }
    missing = [
        f"{path.relative_to(REPO)}:{n.lineno} {n.attr}"
        for path in sorted((REPO / "rat").rglob("*.py"))
        for n in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(n, ast.Attribute) and ast.unparse(n.value) == "ctx.runtime" and n.attr not in has
    ]
    assert missing == []
