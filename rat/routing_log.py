"""Routing decision log: one row per attempt of a turn, so local-vs-cloud routing can be labeled and measured later.

Stores a short redacted prompt snippet (never the full prompt) in routing.jsonl, apart from runlog.jsonl.
`label` is empty until a human fills it: "local" (should have stayed local) or "cloud" (needed the cloud lane).
`end` is how the turn ended, on the row of the attempt that ended it: a checked ending says whether the lane did the job.
"""
from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path

from rat.secret_guard import find_secrets, redact

SNIPPET_CHARS = 200
_CHECKED = {"passed": True, "proven": True, "failed": False}  # the endings of a turn that rest on evidence


def snippet(prompt: str) -> str:
    text = " ".join((prompt or "").split())[:SNIPPET_CHARS]
    return redact(text, find_secrets(text))


def append_routing(path: Path, *, turn_id: str, prompt: str, intent: str, route_agent: str, route_reason: str,
                   triaged_local: bool, epistemic_label: str, escalated: bool, final_agent: str,
                   completed: bool | None, notes: tuple[str, ...] = (), end: str = "") -> None:
    row = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "turn_id": turn_id,
        "prompt_snippet": snippet(prompt),
        "prompt_chars": len(prompt or ""),
        "intent": intent,
        "route_agent": route_agent,
        "route_reason": route_reason,
        "triaged_local": triaged_local,
        "epistemic_label": epistemic_label,
        "escalated": escalated,
        "final_agent": final_agent,
        "completed": completed,
        "notes": list(notes),
        "label": "",
        "end": end,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False) + "\n")


def append_turn(path: Path, attempts: Sequence[tuple[dict, bool]], end: str) -> None:
    """The rows of one turn that ended as `end`. `attempts`: the arguments of `append_routing`, and whether the project
    check was red after that attempt. An earlier lane gets no credit for a later lane's fix: it failed."""
    last = {row["final_agent"]: n for n, (row, _red) in enumerate(attempts)}
    for n, (row, red) in enumerate(attempts):
        if n == len(attempts) - 1:
            its_end = end
        else:
            its_end = "failed" if red and last[row["final_agent"]] == n else ""
        append_routing(path, **row, end=its_end)


def check_label(row: dict) -> bool | None:
    """Did the lane do the job? None when no check says so."""
    return _CHECKED.get(row.get("end", ""))


def lane_labels(rows: list[dict]) -> dict[str, tuple[int, int]]:
    """lane -> (turns that passed their check, turns that failed it), for lanes with a checked turn."""
    out: dict[str, tuple[int, int]] = {}
    for row in rows:
        if (ok := check_label(row)) is not None:
            good, bad = out.get(row["final_agent"], (0, 0))
            out[row["final_agent"]] = (good + ok, bad + (not ok))
    return out


def read_routing(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def error_report(rows: list[dict]) -> dict:
    """Routing error rates over labeled rows. Both error directions, plus how many rows are still unlabeled."""
    labeled = [r for r in rows if r.get("label") in ("local", "cloud")]
    went_local = [r for r in labeled if r["triaged_local"] and not r["escalated"]]
    went_cloud = [r for r in labeled if not r["triaged_local"] or r["escalated"]]
    local_wrong = [r for r in went_local if r["label"] == "cloud"]
    cloud_wasted = [r for r in went_cloud if r["label"] == "local"]
    return {
        "rows": len(rows),
        "labeled": len(labeled),
        "unlabeled": len(rows) - len(labeled),
        "went_local": len(went_local),
        "local_should_have_been_cloud": len(local_wrong),
        "went_cloud": len(went_cloud),
        "cloud_could_have_been_local": len(cloud_wasted),
    }
