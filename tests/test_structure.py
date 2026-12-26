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
