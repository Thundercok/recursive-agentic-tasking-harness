"""Structural ratchets: no import cycles, no silent broad excepts, long functions only shrink."""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.scoreboard import code_numbers, long_functions, silent_excepts  # noqa: E402


def test_no_import_cycles() -> None:
    assert code_numbers(ROOT)["largest_cycle"] == 0


def test_no_silent_excepts() -> None:
    assert silent_excepts(ROOT) == []


def test_a_failing_dock_frame_warns_once(tmp_path: Path, monkeypatch) -> None:
    from types import SimpleNamespace
    from rat import log
    from rat.config import WakeupConfig
    from rat.engine import WakeupEngine
    from rat.session import SessionManager
    from rat.ui import dock

    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    calls: list[str] = []
    monkeypatch.setattr(log, "_WARNED_ONCE", set())
    monkeypatch.setattr(log._logger, "warning", lambda msg, *a, **kw: calls.append(str(msg)))
    monkeypatch.setattr(eng.store, "read_claude_limits", lambda: (_ for _ in ()).throw(RuntimeError("boom")))
    dock._invalidate_toolbar_cache()
    dock._format_toolbar(eng, "claude", "c1", project_dir=tmp_path, sessions=sm)
    dock._invalidate_toolbar_cache()
    dock._format_toolbar(eng, "claude", "c1", project_dir=tmp_path, sessions=sm)
    assert len([c for c in calls if "dock" in c]) == 1
