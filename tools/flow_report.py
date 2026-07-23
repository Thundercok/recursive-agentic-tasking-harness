"""How turns went through the turn graph, from every project's flows.log.

Usage: uv run python tools/flow_report.py [sessions folder]"""
from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path


def read_rows(sessions: Path) -> list[dict]:
    rows = []
    for fp in sorted(sessions.glob("*/flows.log")):
        for line in fp.read_text(encoding="utf-8", errors="replace").splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if isinstance(row, dict) and "end" in row:
                rows.append(row)
    return rows


def _facts(row: dict) -> list[tuple[str, str]]:
    return [(s["node"], s["fact"]) for s in row.get("path") or []]


def _fixes(row: dict) -> list[bool]:
    """For each fix: was the next check green, before another fix?"""
    out: list[bool] = []
    waiting = False
    for node, fact in _facts(row):
        if node == "fix":
            out.append(False)
            waiting = True
        elif node == "check" and waiting:
            out[-1], waiting = fact == "green", False
    return out


def summarize(rows: list[dict]) -> dict:
    """`ends` maps each ending to (turns, mean tokens)."""
    changed = [r for r in rows if r.get("changed")]
    fixes = [f for r in rows for f in _fixes(r)]
    tokens: dict[str, list[int]] = defaultdict(list)
    for r in rows:
        tokens[r["end"]].append(int(r.get("tokens") or 0))
    return {
        "turns": len(rows),
        "changed": len(changed),
        "checked": sum(any(n == "check" and f in ("green", "red") for n, f in _facts(r)) for r in changed),
        "fixes": len(fixes),
        "fixes_green": sum(fixes),
        "ends": {end: (len(t), round(sum(t) / len(t))) for end, t in tokens.items()},
    }


def _share(part: int, whole: int) -> str:
    return f"{part} of {whole} ({round(100 * part / whole)}%)" if whole else "none yet"


def main(argv: list[str]) -> None:
    if argv:
        root = Path(argv[0])
    else:
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from rat.config import load_config

        root = load_config().sessions_dir
    got = summarize(read_rows(root))
    if not got["turns"]:
        print(f"no turns logged under {root}")
        return
    print(f"turns                       {got['turns']}")
    print(f"changed files, and checked  {_share(got['checked'], got['changed'])}")
    print(f"fixes that led to green     {_share(got['fixes_green'], got['fixes'])}")
    print(f"\n{'ending':<14}{'turns':>6}{'mean tokens':>13}")
    for end, (n, mean) in sorted(got["ends"].items(), key=lambda kv: -kv[1][0]):
        print(f"{end:<14}{n:>6}{mean:>13,}")


if __name__ == "__main__":
    main(sys.argv[1:])
