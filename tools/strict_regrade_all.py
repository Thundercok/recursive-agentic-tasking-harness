#!/usr/bin/env python3
"""Strict-regrade every saved run under results/ with the Kaggle-style grade_patch, then print a board.

Walks every directory that holds per_task.jsonl + patches/, grades each non-empty patch on whole test files
(protected hunks stripped, gold-only env failures forgiven), caches by (task, patch hash) so reruns are cheap,
and writes results/strict_regrade_all.json.

usage: strict_regrade_all.py [--workers 6] [--board-only]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import local_m1_eval as L  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / "results" / "strict_regrade_all.json"
CACHE = L.CACHE_ROOT / "strict_grades.json"
HELDOUT24 = set(json.load(open(REPO / "data" / "heldout24_seed0.json")))
TASKS = {json.loads(x)["instance_id"]: json.loads(x) for x in open(REPO / "data" / "tasks.jsonl")}


def key(tid: str, patch: str) -> str:
    return tid + ":" + hashlib.sha1(patch.encode()).hexdigest()[:16]


def collect_runs() -> list[dict]:
    rows = []
    for pt in sorted((REPO / "results").rglob("per_task.jsonl")):
        vdir = pt.parent
        if not (vdir / "patches").is_dir():
            continue
        for line in pt.read_text().splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            tid = r.get("id")
            if tid not in TASKS:
                continue
            diff = vdir / "patches" / f"{tid}.diff"
            patch = diff.read_text() if diff.is_file() else ""
            rows.append(dict(run=str(vdir.parent.relative_to(REPO / "results")), variant=vdir.name, id=tid,
                             split="heldout24" if tid in HELDOUT24 else "dev16", patch=patch,
                             colab_resolved=r.get("resolved"), err=r.get("error"), calls=r.get("tool_calls")))
    return rows


def _venv(repo: str) -> tuple[Path, Path]:
    cache = L.ensure_repo_cache(repo)
    return cache, L.VENVS_CACHE / repo.replace("/", "__")


def grade_one(tid: str, patch: str) -> tuple[str, bool, int, str]:
    t = TASKS[tid]
    cache, venv = _venv(t["repo"])
    try:
        ok, rc, tail = L.grade_patch(cache, venv, t, patch, strict=True)
    except Exception as e:  # a grader crash is recorded, never counted as a pass
        ok, rc, tail = False, -99, f"grader_error: {e}"[:300]
    return key(tid, patch), bool(ok), rc, tail[-300:]


def warm_up() -> None:
    """Build venvs and gold env caches once, in this process, so workers never race on them."""
    for repo in sorted({t["repo"] for t in TASKS.values()}):
        cache = L.ensure_repo_cache(repo)
        sample = next(t for t in TASKS.values() if t["repo"] == repo)
        with tempfile.TemporaryDirectory() as td:
            ws = Path(td) / "ws"
            L.checkout_task_workspace(cache, sample["base_commit"], ws)
            venv = L.ensure_repo_venv(repo, ws)
        for t in TASKS.values():
            if t["repo"] == repo:
                L.gold_env_failures(cache, venv, t)


def board(rows: list[dict], grades: dict) -> list[dict]:
    per = defaultdict(list)
    for r in rows:
        g = grades.get(key(r["id"], r["patch"])) if r["patch"].strip() else None
        per[(r["run"], r["variant"])].append((r, bool(g and g["ok"])))
    out = []
    for (run, var), items in per.items():
        ho = [p for r, p in items if r["split"] == "heldout24"]
        dev = [p for r, p in items if r["split"] == "dev16"]
        out.append(dict(run=run, variant=var, n=len(items), strict=sum(p for _, p in items),
                        ho=sum(ho), n_ho=len(ho), dev=sum(dev), n_dev=len(dev),
                        colab=sum(bool(r["colab_resolved"]) for r, _ in items),
                        empty=sum(not r["patch"].strip() for r, _ in items),
                        passes=sorted(r["id"] for r, p in items if p)))
    return sorted(out, key=lambda b: (-b["ho"] / max(b["n_ho"], 1), -b["strict"] / max(b["n"], 1)))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--board-only", action="store_true")
    a = ap.parse_args()

    rows = collect_runs()
    grades = json.loads(CACHE.read_text()) if CACHE.is_file() else {}
    todo = {key(r["id"], r["patch"]): (r["id"], r["patch"]) for r in rows if r["patch"].strip()}
    todo = {k: v for k, v in todo.items() if k not in grades}
    print(f"{len(rows)} task-runs, {len(todo)} unique patches left to grade", flush=True)

    if todo and not a.board_only:
        warm_up()
        done = 0
        with ProcessPoolExecutor(a.workers) as ex:
            futs = [ex.submit(grade_one, tid, p) for tid, p in todo.values()]
            for f in as_completed(futs):
                k, ok, rc, tail = f.result()
                grades[k] = dict(ok=ok, rc=rc, tail=tail)
                done += 1
                if done % 25 == 0 or done == len(futs):
                    CACHE.write_text(json.dumps(grades))
                    print(f"  graded {done}/{len(futs)}", flush=True)

    b = board(rows, grades)
    OUT.write_text(json.dumps(dict(board=b, rows=[{k: v for k, v in r.items() if k != "patch"} | dict(
        strict_pass=bool(r["patch"].strip() and grades.get(key(r["id"], r["patch"]), {}).get("ok")))
        for r in rows]), indent=1))
    print(f"\n{'run':<34} {'variant':<34} {'HO':>7} {'dev':>7} {'strict':>8} {'colab':>6} {'empty':>5}")
    for x in b:
        print(f"{x['run']:<34} {x['variant']:<34} {x['ho']:>3}/{x['n_ho']:<3} {x['dev']:>3}/{x['n_dev']:<3} "
              f"{x['strict']:>3}/{x['n']:<4} {x['colab']:>6} {x['empty']:>5}")
    print(f"\nwrote {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
