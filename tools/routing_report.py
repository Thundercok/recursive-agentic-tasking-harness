"""Label and report on routing decisions. Usage: routing_report.py [--label]  (label: walk unlabeled rows).

Reads <state dir>/routing.jsonl (RAT_STATE_DIR, default ~/.local/state/rat)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from rat.config import load_config  # noqa: E402
from rat.routing_log import error_report, lane_labels, read_routing  # noqa: E402


def main() -> None:
    if {"-h", "--help"} & set(sys.argv[1:]):
        print(__doc__)
        return
    path = load_config().routing_file
    rows = read_routing(path)
    if not rows:
        print(f"no routing decisions logged yet ({path})")
        return
    if "--label" in sys.argv:
        for r in rows:
            if r.get("label"):
                continue
            print(f"\n[{r['route_agent']}->{r['final_agent']} esc={r['escalated']}] {r['prompt_snippet']}")
            ans = input("should this be (l)ocal, (c)loud, (s)kip, (q)uit? ").strip().lower()
            if ans == "q":
                break
            if ans in ("l", "c"):
                r["label"] = "local" if ans == "l" else "cloud"
        path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    for k, v in error_report(rows).items():
        print(f"{k:32} {v}")
    print("\nwhat the project check said, per lane")
    for lane, (good, bad) in sorted(lane_labels(rows).items()):
        print(f"  {lane:14} {good:5} passed or proven {bad:5} failed")


if __name__ == "__main__":
    main()
