"""Append-only JSONL run log for passive benchmarking."""
from __future__ import annotations

import json
import os
import sys
from dataclasses import asdict, dataclass, fields, replace
from datetime import datetime, timezone
from pathlib import Path

from rat.jsonio import jsonl_lines, tail_lines


@dataclass(frozen=True)
class RunLogEntry:
    task_id: str
    agent: str
    version: str
    budget: dict
    tokens: int | None
    seconds: float
    verdict: str
    raw_log_paths: list[str]
    timestamp: str = ""
    # One row per model call. The fields below were added later; rows written before them load with the defaults.
    turn_id: str = ""  # groups the calls of one chat turn (primary, escalation, check-fix)
    role: str = "primary"  # chat: primary | escalation | check_fix | check_escalation; /tree: planner | leaf
    model: str = ""  # model slug the lane ran, "" for the lane default
    route_reason: str = ""  # why the router picked this lane
    task_tier: str = ""  # light | routine | complex
    quota_trust: str = ""  # trust in the lane's quota reading when routed: fresh | estimated | stale | unknown | unlimited
    token_source: str = ""  # where `tokens` came from: actual (provider usage) | none (not reported) | "" (row predates this field)
    est_tokens: int | None = None  # len/4 estimate of prompt + response, for every call
    completed: bool | None = None  # exit 0 and not rejected by verification
    context_action: str = ""  # context_controller action for resumed stateful turns
    cost_usd: float | None = None  # dollars for this call (None when neither reported nor estimated); see cost_source
    chat_key: str = ""  # project:chat the call belongs to; "" for rows written before this field
    context_saved_tokens: int = 0  # estimated uncached-equivalent tokens saved by context reset
    cost_source: str = ""  # where cost_usd came from: provider (CLI billed it) | table (prices.json estimate) |
    # estimated (a Claude run RAT stopped: from its tokens and the priced runs of its model) | ""
    billable_tokens: int | None = None  # uncached-equivalent burn (cache reads at 0.1x): what the quota counts; `tokens` is the raw total
    reject_reason: str = ""  # non-empty when verdict == "rejected"
    # The call's tokens by kind, summed over its API calls; None when the lane does not report them.
    input_tokens: int | None = None  # uncached input
    output_tokens: int | None = None
    cache_write_tokens: int | None = None
    cache_read_tokens: int | None = None
    tree_id: str = ""  # the /tree run the call belongs to; "" for a chat turn
    node_id: str = ""  # its node in that tree
    parent_id: str = ""  # that node's parent; "" for the root
    effort: str = ""  # effort level the lane ran at; "" when none was sent, or the row predates this field
    overhead_ms: int | None = None  # pre-agent overhead on the first call of a turn

    def with_timestamp(self) -> RunLogEntry:
        if self.timestamp:
            return self
        return replace(self, timestamp=datetime.now(timezone.utc).isoformat())


def append_entry(log_path: Path, entry: RunLogEntry) -> RunLogEntry:
    """Append a single RunLogEntry as one JSONL line (append-only)."""
    stamped = entry.with_timestamp()
    log_path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(asdict(stamped), ensure_ascii=False) + "\n"
    while True:
        with log_path.open("a", encoding="utf-8") as f:
            try:
                import fcntl
                fcntl.flock(f, fcntl.LOCK_EX)  # one writer at a time across processes
            except (ImportError, OSError):
                pass
            # `/cost backfill` may have replaced the file while this waited for the lock: write to the new one.
            try:
                if os.fstat(f.fileno()).st_ino != os.stat(log_path).st_ino:
                    continue
            except OSError:
                pass
            f.write(line)
            f.flush()
        return stamped


def read_entries(log_path: Path, last: int = 0) -> list[RunLogEntry]:
    """Read the entries of a JSONL run log; `last` > 0 reads only about that many from the end.

    The log only grows. The Web Desk asks for its last 30 rows after every turn, and reading the whole file for
    them took longer than the 6 s the history panel waits once the log reached a few hundred thousand calls.
    """
    if not log_path.exists():
        return []
    if last > 0:
        lines, _ = tail_lines(log_path, last)
        return _parse(lines, log_path)[-last:]
    return _parse(jsonl_lines(log_path.read_text(encoding="utf-8", errors="replace")), log_path)


def _parse(lines: list[str], log_path: Path) -> list[RunLogEntry]:
    out: list[RunLogEntry] = []
    known = {f.name for f in fields(RunLogEntry)}
    bad = 0
    for ln in lines:
        if not ln.strip():
            continue
        try:
            row = json.loads(ln)
            out.append(RunLogEntry(**{k: v for k, v in row.items() if k in known}))
        except (ValueError, TypeError, AttributeError):
            bad += 1  # truncated or foreign row: skip it, keep the rest readable
    if bad:
        print(f"rat: skipped {bad} unreadable run-log row(s) in {log_path}", file=sys.stderr)
    return out
