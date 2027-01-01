#!/usr/bin/env python3
"""Pointer numbers per /tree run and per chat family, from the project's store (RAT_PTR=1 runs):
summary cache hits, dedupe (bytes referenced / unique bytes), merge checks by verdict, rebases, deref tokens vs budget.

    python tools/ptr_report.py [--workdir DIR]
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from rat.ptr.contract import load_report
from rat.ptr.errors import PtrError
from rat.ptr.objects import ObjectStore


def family(ns: str) -> str:
    """tree/<id> or chat/<family>: the first two parts of a namespace."""
    return "/".join(ns.split("/")[:2])


def events(store: ObjectStore) -> list[dict]:
    fp = store.root / "events.jsonl"
    out = []
    for line in fp.read_text(encoding="utf-8").splitlines() if fp.is_file() else []:
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def dedupe(store: ObjectStore, names: list[str]) -> tuple[int, int]:
    """(bytes referenced by the reports, counting repeats; bytes of the unique objects among them)."""
    logical, unique = 0, {}
    for name in names:
        rep = load_report(store, name[: -len("/report")])
        if rep is None:
            continue
        oids = [e.oid for e in rep.read_set]
        for ptr in [o.ptr for o in rep.outputs] + ([rep.trace] if rep.trace else []):
            try:
                from rat.ptr.resolve import resolve

                oids.append(resolve(store, ptr).oid)
            except PtrError:
                continue
        for oid in oids:
            try:
                size = store.info(oid).size
            except PtrError:
                continue
            logical += size
            unique[oid] = size
    return logical, sum(unique.values())


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--workdir", default=".", help="a folder of the project (default: here)")
    args = ap.parse_args()
    with ObjectStore.for_workdir(Path(args.workdir)) as store:
        evs = events(store)
        sums = [e for e in evs if e["type"] == "summary"]
        hits = sum(1 for e in sums if e.get("cached"))
        print(f"summary cache: {hits} hits of {len(sums)} ({hits / len(sums):.0%})" if sums else "summary cache: no calls")
        groups: dict[str, list[dict]] = defaultdict(list)
        for e in evs:
            if e.get("ns"):
                groups[family(e["ns"])].append(e)
        for fam, rows in sorted(groups.items()):
            verdicts = Counter(e["verdict"] for e in rows if e["type"] == "stale")
            rebases = Counter(e["outcome"] for e in rows if e["type"] == "rebase")
            reports = [e for e in rows if e["type"] == "report_saved" and not e.get("joined")]
            deref = sum(int(e.get("deref_tokens") or 0) for e in reports)
            briefs = sum(1 for e in rows if e["type"] == "brief_saved")
            budget = sum(1 for e in rows if e["type"] == "budget_refused")
            logical, unique = dedupe(store, [n for n in store.ref_names(fam + "/") if n.endswith("/report")])
            ratio = f"{logical / unique:.2f}x" if unique else "-"
            print(f"\n{fam}")
            print(f"  briefs {briefs} · reports {len(reports)} · deref {deref:,} tok over {briefs} brief(s)"
                  f" · refused for budget {budget}")
            print("  merge checks: " + (", ".join(f"{k} {v}" for k, v in sorted(verdicts.items())) or "none"))
            print("  rebases: " + (", ".join(f"{k} {v}" for k, v in sorted(rebases.items())) or "none"))
            print(f"  dedupe: {logical:,} bytes referenced / {unique:,} unique = {ratio}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
