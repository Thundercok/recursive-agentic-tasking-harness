"""The check a project already has: its tests and lint, read from its files. Nothing is run or installed here."""
from __future__ import annotations

import json
import os
import re
import shlex
import shutil
from pathlib import Path

_LOCKS = (("bun.lock", "bun"), ("bun.lockb", "bun"), ("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"))
_OWN_SCRIPTS = ("scripts/check.sh", "tools/check.sh")  # a project's own full check
_NATIVE = (("Cargo.toml", "cargo test"), ("go.mod", "go test ./..."), ("Package.swift", "swift test"))
_DIFF_B_RE = re.compile(r"^\+\+\+ b/(.+?)\s*$", re.MULTILINE)
_PYTEST_CLAUSE_RE = re.compile(r"^(?P<runner>\S+(?:\s+run)?(?:\s+--no-sync)?(?:\s+python)?)\s+-m\s+pytest(?:\s+-q)?$")
_NODE_CLAUSE_RE = re.compile(r"^(?P<runner>bun|npm|pnpm|yarn)\s+run\s+(?P<script>lint|test)$")
_SMALL_PYTEST_SUITE = 8
_DOC_ONLY_EXTS = (".md", ".mdx", ".rst", ".adoc", ".docx", ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".svg")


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


def _diff_rel_paths(diff: str) -> list[str]:
    seen: list[str] = []
    for m in _DIFF_B_RE.finditer(diff or ""):
        rel = m.group(1).strip().strip('"')
        if rel and rel != "/dev/null" and rel not in seen:
            seen.append(rel)
    return seen


def _matched_pytests(workdir: Path, py_files: list[str]) -> list[str]:
    matched: list[str] = []
    tests_dir = workdir / "tests"
    for rel in py_files:
        p = Path(rel)
        if (p.name.startswith("test_") or p.name.endswith("_test.py")) and (workdir / rel).is_file():
            if rel not in matched:
                matched.append(rel)
            continue
        stem = p.stem
        if stem.startswith("_"):
            continue
        direct = Path("tests") / f"test_{stem}.py"
        if (workdir / direct).is_file() and direct.as_posix() not in matched:
            matched.append(direct.as_posix())
        if tests_dir.is_dir():
            for cand in sorted(tests_dir.glob(f"*/test_{stem}.py")):
                crel = cand.relative_to(workdir).as_posix()
                if crel not in matched:
                    matched.append(crel)
    return matched


def _scope_pytest_clause(clause: str, runner: str, workdir: Path, rels: list[str]) -> tuple[str | None, bool]:
    py_Touch = [r for r in rels if r.endswith((".py", "pyproject.toml", "pytest.ini"))]
    if not py_Touch:
        return None, True
    py_files = [r for r in rels if r.endswith(".py") and (workdir / r).is_file()]
    all_tests = list((workdir / "tests").rglob("test_*.py")) if (workdir / "tests").is_dir() else []
    if 0 < len(all_tests) <= _SMALL_PYTEST_SUITE:
        return clause, False
    matched = _matched_pytests(workdir, py_files)
    compile_part = f"{runner} -m py_compile " + " ".join(shlex.quote(r) for r in py_files) if py_files else ""
    if matched:
        test_part = f"{runner} -m pytest -q " + " ".join(shlex.quote(r) for r in matched)
        return (f"{compile_part} && {test_part}" if compile_part else test_part), True
    if compile_part:
        return compile_part, True
    return clause, False


def _scope_node_clause(clause: str, runner: str, script: str, workdir: Path, rels: list[str]) -> tuple[str | None, bool]:
    ts_exts = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")
    js_touch = [r for r in rels if r.endswith((*ts_exts, "package.json", "tsconfig.json", "vite.config.ts"))]
    if not js_touch:
        return None, True
    if script == "lint":
        return clause, True
    try:
        pkg_scripts = json.loads(_read(workdir / "package.json")).get("scripts") or {}
    except (ValueError, AttributeError):
        pkg_scripts = {}
    raw_test = str(pkg_scripts.get("test") or "")
    if "tsx --test" not in raw_test:
        return clause, False
    matched: list[str] = []
    for rel in rels:
        p = Path(rel)
        if p.suffix not in ts_exts:
            continue
        if ".test." in p.name and (workdir / rel).is_file():
            if rel not in matched:
                matched.append(rel)
        else:
            for ext in (p.suffix, ".ts", ".tsx"):
                cand = p.with_name(f"{p.stem}.test{ext}")
                if (workdir / cand).is_file() and cand.as_posix() not in matched:
                    matched.append(cand.as_posix())
    if not matched:
        return None, True
    exec_prefix = "bun x tsx --test" if runner == "bun" and shutil.which("bun") else "npx tsx --test"
    return f"{exec_prefix} " + " ".join(shlex.quote(r) for r in matched), True


def scoped_check_cmd(cmd: str, workdir: Path, diff: str) -> tuple[str, bool]:
    """Narrow an unfiltered project `cmd` to the files touched in `diff`.

    Returns `(effective_cmd, is_scoped)`. `effective_cmd == ""` with `is_scoped == True` means only
    non-code files (e.g. Markdown docs) changed so the heavy suite is skipped for this turn.
    Disabled when `RAT_SCOPED_CHECK=0`.
    """
    if os.environ.get("RAT_SCOPED_CHECK", "1").strip().lower() in ("0", "false", "no", "off"):
        return cmd, False
    rels = _diff_rel_paths(diff)
    if not rels or not cmd:
        return cmd, False
    parts = [p.strip() for p in cmd.split("&&") if p.strip()]
    out_parts: list[str] = []
    scoped_any = False
    for part in parts:
        m_py = _PYTEST_CLAUSE_RE.match(part)
        if m_py:
            narrowed, did = _scope_pytest_clause(part, m_py.group("runner"), workdir, rels)
            scoped_any = scoped_any or did
            if narrowed:
                out_parts.append(narrowed)
            continue
        m_js = _NODE_CLAUSE_RE.match(part)
        if m_js:
            narrowed, did = _scope_node_clause(part, m_js.group("runner"), m_js.group("script"), workdir, rels)
            scoped_any = scoped_any or did
            if narrowed:
                out_parts.append(narrowed)
            continue
        out_parts.append(part)
    if not scoped_any:
        return cmd, False
    if not out_parts and not all(r.lower().endswith(_DOC_ONLY_EXTS) for r in rels):
        return cmd, False
    return " && ".join(out_parts), True
