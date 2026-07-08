"""Label and report on routing decisions. Usage: routing_report.py [--label]  (label: walk unlabeled rows)."""
import json
import sys
from pathlib import Path

from agent_p_core.routing_log import error_report, read_routing

PATH = Path.home() / ".local" / "state" / "agent-p" / "routing.jsonl"


def main() -> None:
    rows = read_routing(PATH)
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
        PATH.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    for k, v in error_report(rows).items():
        print(f"{k:32} {v}")


if __name__ == "__main__":
    main()
