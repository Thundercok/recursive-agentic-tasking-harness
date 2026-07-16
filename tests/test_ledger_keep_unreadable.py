"""An unreadable ledger file is set aside, not overwritten by the next turn's events."""
from __future__ import annotations

import json
from pathlib import Path

from rat.config import WakeupConfig
from rat.ledger import StateEvent
from rat.store import WorkspaceStore


def test_unreadable_ledger_is_kept(tmp_path: Path):
    st = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    proj = tmp_path / "proj"
    proj.mkdir()
    lf = st._ledger_file(proj, "c1")
    lf.parent.mkdir(parents=True)
    body = json.dumps([{"turn": 1, "type": "decision", "key": "db", "value": "use sqlite"}]) + "\n}"
    lf.write_text(body, encoding="utf-8")
    st.append_ledger_events(proj, [StateEvent(2, "file_touched", "a.py", "a.py", "diff")], chat_id="c1")
    kept = [p for p in lf.parent.iterdir() if p.name.startswith("c1.ledger.json.corrupt")]
    assert len(kept) == 1 and kept[0].read_text(encoding="utf-8") == body
    assert [e.key for e in st.load_ledger(proj, "c1")] == ["a.py"]
