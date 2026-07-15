import json
import math

from rat.cost_backfill import sane_cost
from rat.ledger import load_ledger_events


def test_sane_cost_drops_infinity_even_with_ceiling_disabled():
    assert sane_cost(math.inf, ceiling=0) is None
    assert sane_cost(1.5, ceiling=0) == 1.5


def test_one_bad_ledger_row_keeps_the_others(tmp_path):
    p = tmp_path / "ledger.json"
    p.write_text(json.dumps([
        {"turn": 1, "type": "decision", "key": "db", "value": "postgres"},
        {"turn": "not-a-number", "type": "decision", "key": "x", "value": "y"},
        {"turn": 3, "type": "decision", "key": "lang", "value": "python"},
    ]), encoding="utf-8")
    keys = [e.key for e in load_ledger_events(p)]
    assert keys == ["db", "lang"]
