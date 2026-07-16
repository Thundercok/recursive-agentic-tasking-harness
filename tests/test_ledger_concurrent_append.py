"""Ledger events appended at the same time (a turn's diff events and the background extraction) are all kept."""
from __future__ import annotations

import threading
import time
from pathlib import Path

from rat import ledger
from rat.config import WakeupConfig
from rat.ledger import StateEvent
from rat.store import WorkspaceStore


def test_concurrent_appends_keep_every_event(tmp_path: Path, monkeypatch):
    st = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "proj"
    proj.mkdir()
    real = ledger.load_ledger_events

    def slow(p):
        out = real(p)
        time.sleep(0.1)
        return out

    monkeypatch.setattr(ledger, "load_ledger_events", slow)
    errors: list[BaseException] = []

    def add(i: int) -> None:
        try:
            st.append_ledger_events(proj, [StateEvent(1, "fact", f"k{i}", f"v{i}", "user")], chat_id="c")
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    ts = [threading.Thread(target=add, args=(i,)) for i in range(4)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    monkeypatch.setattr(ledger, "load_ledger_events", real)
    assert not errors
    assert sorted(e.key for e in st.load_ledger(proj, "c")) == ["k0", "k1", "k2", "k3"]
