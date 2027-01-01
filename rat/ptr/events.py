"""Pointer metrics: one JSON line per event in <store>/events.jsonl (tools/ptr_report.py reads them). Never raises."""
from __future__ import annotations

import json
from datetime import datetime

from rat.ptr.objects import ObjectStore


def log_event(store: ObjectStore, kind: str, **fields: object) -> None:
    """{"t": local ISO time, "type": kind, **fields}, keys in that order."""
    line = json.dumps({"t": datetime.now().astimezone().isoformat(timespec="seconds"), "type": kind, **fields},
                      ensure_ascii=False)
    try:
        with (store.root / "events.jsonl").open("a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except OSError:
        pass  # a metric is never worth failing a read for
