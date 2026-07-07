"""Append-only JSONL run log for passive benchmarking."""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path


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

    def with_timestamp(self) -> RunLogEntry:
        if self.timestamp:
            return self
        return RunLogEntry(
            task_id=self.task_id,
            agent=self.agent,
            version=self.version,
            budget=self.budget,
            tokens=self.tokens,
            seconds=self.seconds,
            verdict=self.verdict,
            raw_log_paths=self.raw_log_paths,
            timestamp=datetime.now(timezone.utc).isoformat(),
        )


def append_entry(log_path: Path, entry: RunLogEntry) -> RunLogEntry:
    """Append a single RunLogEntry as one JSONL line (append-only)."""
    stamped = entry.with_timestamp()
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(asdict(stamped), ensure_ascii=False) + "\n")
    return stamped


def read_entries(log_path: Path) -> list[RunLogEntry]:
    """Read all entries from a JSONL run log."""
    if not log_path.exists():
        return []
    out: list[RunLogEntry] = []
    for ln in log_path.read_text(encoding="utf-8").splitlines():
        if ln.strip():
            out.append(RunLogEntry(**json.loads(ln)))
    return out
