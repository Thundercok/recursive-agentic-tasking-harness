"""The goals of docs/superpowers/specs/2026-12-24-overhaul-design.md as numbers: the code's shape, and how RAT is used.

Reads the source under rat/ and RAT's own logs. No model call, no network.
Usage: .venv/bin/python tools/scoreboard.py [--days 14] [--json] [--root DIR] [--state DIR]
"""
from __future__ import annotations

import argparse
import ast
import json
import math
import os
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
LONG = 150
_BROAD = {"Exception", "BaseException"}
_REPORTS = {"warn", "warning", "error", "exception", "critical", "info", "debug", "log", "print"}


_PARSED: dict[Path, tuple[tuple, dict[str, tuple[ast.Module, bool]]]] = {}


def _modules(root: Path) -> dict[str, tuple[ast.Module, bool]]:
    """Module name -> (its tree, whether it is a package). Kept while no file under rat/ changes (name, size, mtime):
    code_numbers and the structure tests ask for it several times, and parsing rat/ takes over a second. Callers
    read the trees and never change them."""
    files = sorted((root / "rat").rglob("*.py"))
    key = tuple((str(p), st.st_size, st.st_mtime_ns) for p in files for st in (p.stat(),))
    hit = _PARSED.get(root.resolve())
    if hit is not None and hit[0] == key:
        return hit[1]
    out = {}
    for p in files:
        parts = p.relative_to(root).with_suffix("").parts
        pkg = parts[-1] == "__init__"
        out[".".join(parts[:-1] if pkg else parts)] = (ast.parse(p.read_text(encoding="utf-8")), pkg)
    _PARSED[root.resolve()] = (key, out)
    return out


def _nodes_that_run(tree: ast.AST) -> Iterator[ast.AST]:
    """Every node except the body of `if TYPE_CHECKING:`, which never runs."""
    todo = [tree]
    while todo:
        node = todo.pop()
        yield node
        if isinstance(node, ast.If) and ast.unparse(node.test) in ("TYPE_CHECKING", "typing.TYPE_CHECKING"):
            todo.extend(node.orelse)
        else:
            todo.extend(ast.iter_child_nodes(node))


def _imports(mods: dict[str, tuple[ast.Module, bool]]) -> dict[str, set[str]]:
    graph: dict[str, set[str]] = {}
    for name, (tree, pkg) in mods.items():
        found: set[str] = set()
        for node in _nodes_that_run(tree):
            if isinstance(node, ast.Import):
                found.update(a.name for a in node.names)
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ""
                if node.level:
                    here = name.split(".") if pkg else name.split(".")[:-1]
                    here = here[:len(here) - (node.level - 1)]
                    base = ".".join([*here, base] if base else here)
                found.update(f"{base}.{a.name}" if f"{base}.{a.name}" in mods else base for a in node.names)
        graph[name] = {m for m in found if m in mods and m != name}
    return graph


def _largest_cycle(graph: dict[str, set[str]]) -> int:
    """Modules in the largest group that all reach each other; 0 when there is no cycle."""
    def reach(start: str, edges: dict[str, set[str]]) -> set[str]:
        seen, todo = set(), [start]
        while todo:
            for m in edges[todo.pop()] - seen:
                seen.add(m)
                todo.append(m)
        return seen

    back: dict[str, set[str]] = {m: set() for m in graph}
    for m, deps in graph.items():
        for d in deps:
            back[d].add(m)
    done: set[str] = set()
    largest = 0
    for m in graph:
        if m not in done:
            group = reach(m, graph) & reach(m, back)  # empty unless m reaches itself
            done |= group
            largest = max(largest, len(group))
    return largest


def _is_silent(node: ast.ExceptHandler) -> bool:
    """A broad `except` whose body neither raises, reports nor uses the error."""
    kinds = node.type.elts if isinstance(node.type, ast.Tuple) else [node.type]
    if not any(k is None or ast.unparse(k) in _BROAD for k in kinds):
        return False
    for sub in (s for stmt in node.body for s in ast.walk(stmt)):
        if isinstance(sub, ast.Raise) or (node.name and isinstance(sub, ast.Name) and sub.id == node.name):
            return False
        if isinstance(sub, ast.Call):
            fn = sub.func
            if (fn.attr if isinstance(fn, ast.Attribute) else getattr(fn, "id", "")) in _REPORTS:
                return False
    return True


def silent_excepts(root: Path) -> list[str]:
    """`module:line` of every silent broad except."""
    return [f"{name}:{node.lineno}" for name, (tree, _) in _modules(root).items()
            for node in ast.walk(tree) if isinstance(node, ast.ExceptHandler) and _is_silent(node)]


def long_functions(root: Path) -> dict[str, int]:
    """`module.function` (without the leading `rat.`) -> lines, for functions over 150 lines."""
    out: dict[str, int] = {}

    def visit(node: ast.AST, prefix: str) -> None:
        for child in ast.iter_child_nodes(node):
            named = isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
            name = f"{prefix}.{child.name}" if named else prefix
            if named and not isinstance(child, ast.ClassDef):
                lines = child.end_lineno - child.lineno + 1
                if lines > LONG:
                    out[name.removeprefix("rat.")] = lines
            visit(child, name)

    for mod, (tree, _) in _modules(root).items():
        visit(tree, mod)
    return dict(sorted(out.items(), key=lambda kv: -kv[1]))


def _listed_commands(root: Path) -> int:
    table = root / "rat" / "commands" / "table.py"
    if not table.is_file():
        return 0
    for node in ast.parse(table.read_text(encoding="utf-8")).body:
        target = node.target if isinstance(node, ast.AnnAssign) else node.targets[0] if isinstance(node, ast.Assign) else None
        if isinstance(target, ast.Name) and target.id == "SLASH_COMMANDS":
            return len({cmd.split()[0] for cmd, _ in ast.literal_eval(node.value)})
    return 0


def code_numbers(root: Path) -> dict[str, int]:
    return {
        "largest_cycle": _largest_cycle(_imports(_modules(root))),
        "functions_over_150": len(long_functions(root)),
        "silent_excepts": len(silent_excepts(root)),
        "listed_commands": _listed_commands(root),
    }


def _rows(path: Path) -> Iterator[dict]:
    try:
        with path.open(encoding="utf-8", errors="replace") as fh:
            for line in fh:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if isinstance(row, dict):
                    yield row
    except OSError:
        return


def _since(row: dict, start: datetime) -> bool:
    try:
        at = datetime.fromisoformat(str(row.get("timestamp")))
    except ValueError:
        return False
    return (at if at.tzinfo else at.replace(tzinfo=timezone.utc)) >= start


def _pct(part: int, whole: int) -> float | None:
    return round(100 * part / whole, 1) if whole else None


def use_numbers(state_dir: Path, days: int = 14) -> dict[str, float | int | None]:
    """Numbers of the last `days` days. None means nothing was logged, which is not the same as 0."""
    start = datetime.now(timezone.utc) - timedelta(days=days)
    runs = [r for r in _rows(state_dir / "runlog.jsonl") if _since(r, start)]
    code = checked = changed = proven = 0
    for fp in (state_dir / "sessions").glob("*/*.jsonl"):
        for row in _rows(fp):
            if fp.name == "flows.jsonl":
                if row.get("changed") and (row.get("at") or 0) >= start.timestamp():
                    changed += 1
                    proven += row.get("end") == "proven"
            elif row.get("diff") and _since(row, start):
                code += 1
                checked += row.get("check_passed") is not None
    waits = sorted(r["overhead_ms"] for r in runs if r.get("overhead_ms") is not None)
    raw = state_dir / "raw"
    size = sum(p.stat().st_size for p in raw.iterdir() if p.is_file()) if raw.is_dir() else 0
    return {
        "runs_per_day": round(len(runs) / days, 1) if runs else None,
        "code_turns": code,
        "checked_pct": _pct(checked, code),
        "proven_pct": _pct(proven, changed),
        "raw_gb": round(size / 1e9, 3),
        "overhead_p90_ms": waits[math.ceil(0.9 * len(waits)) - 1] if waits else None,
    }


# number -> (what it is, the design's target)
_LABELS = {
    "largest_cycle": ("largest import cycle, modules", "0"),
    "functions_over_150": (f"functions over {LONG} lines", "9 or fewer"),
    "silent_excepts": ("broad excepts that hide the error", "0"),
    "listed_commands": ("commands listed", "42"),
    "runs_per_day": ("runs per day", ""),
    "code_turns": ("turns that changed code", ""),
    "checked_pct": ("of those, ran a check, %", "80"),
    "proven_pct": ("of those, proven, %", ""),
    "raw_gb": ("raw logs, GB", "under 1"),
    "overhead_p90_ms": ("RAT's own time before the agent, p90 ms", "under 300"),
}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--days", type=int, default=14)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--root", type=Path, default=REPO)
    ap.add_argument("--state", type=Path, default=Path(os.environ.get("RAT_STATE_DIR") or Path.home() / ".local/state/rat"))
    args = ap.parse_args(argv)
    code, use = code_numbers(args.root), use_numbers(args.state, args.days)
    if args.json:
        print(json.dumps({"code": code, "use": use, "long_functions": long_functions(args.root),
                          "silent_excepts": silent_excepts(args.root)}, indent=2))
        return 0
    for title, group in (("Code", code), (f"Use, last {args.days} days", use)):
        print(title)
        for key, value in group.items():
            label, target = _LABELS[key]
            print(f"  {label:<42}{'not logged' if value is None else value:>10}   {'target ' + target if target else ''}".rstrip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
