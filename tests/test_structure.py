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


ALLOWED_LONG: dict[str, int] = {
    # Task 14 of the v2 plan splits these three; take each one out of here when it is done.
    "adapters.claude_code.ClaudeCodeAdapter.run": 367,
    "cli._main": 259,
    "adapters.agy.AgyAdapter.run": 203,
    "picker.inline_agent_palette_async": 253,
    "token_diet_radar.scout_candidate_targets": 242,
    "token_diet_surgical.expand_surgical_attachments": 232,
    "turn_context.prepare_turn_context": 205,
    "picker._build_select_app": 180,
    "runtime.run_turn": 167,
    "health._evaluate_core": 166,
    "log_compressor.compress_tool_output": 160,
    "shell._assist_and_submit_async": 159,
}


def test_long_functions_only_shrink() -> None:
    actual = long_functions(ROOT)
    extra = set(actual) - set(ALLOWED_LONG)
    assert not extra, f"new functions over 150 lines: {sorted(extra)}"
    grew = {k: (actual[k], ALLOWED_LONG[k]) for k in actual if actual[k] > ALLOWED_LONG[k]}
    assert not grew, f"long functions grew: {grew}"
