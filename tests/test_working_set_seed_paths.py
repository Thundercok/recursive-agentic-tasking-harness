"""Regression tests: build_working_set_seed reads the files it was given."""
from __future__ import annotations

from pathlib import Path

from rat.context_controller import build_working_set_seed


def test_dot_directories_and_dotfiles_keep_their_leading_dot(tmp_path: Path) -> None:
    (tmp_path / ".github/workflows").mkdir(parents=True)
    (tmp_path / ".github/workflows/ci.yml").write_text("name: REAL CI\n")
    (tmp_path / "github/workflows").mkdir(parents=True)
    (tmp_path / "github/workflows/ci.yml").write_text("name: DECOY\n")
    (tmp_path / ".eslintrc.js").write_text("module.exports = { root: true };\n")
    (tmp_path / "mod.ts").write_text("export const x = 1;\n")

    digest = build_working_set_seed(tmp_path, (".github/workflows/ci.yml", ".eslintrc.js", "./mod.ts"))

    assert "--- Working File: .github/workflows/ci.yml ---" in digest
    assert "REAL CI" in digest and "DECOY" not in digest
    assert "--- Working File: .eslintrc.js ---" in digest
    assert "--- Working File: mod.ts ---" in digest


def test_python_working_file_gets_a_symbol_outline_with_the_prompted_body(tmp_path: Path) -> None:
    src = "\n".join(f"X{i} = {i}" for i in range(150)) + "\n\n\ndef compute_total(items):\n    return sum(items)\n"
    (tmp_path / "app.py").write_text(src)

    digest = build_working_set_seed(tmp_path, ("app.py",), prompt="fix compute_total")

    assert "compute_total" in digest
    assert "return sum(items)" in digest
    assert "L1: X0 = 0" not in digest
