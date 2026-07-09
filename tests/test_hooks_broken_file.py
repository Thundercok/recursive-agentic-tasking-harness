"""A hooks file with a typo is neither silently ignored nor overwritten."""
from __future__ import annotations

import pytest

from rat import hooks

BROKEN = '{"before_apply": ["pytest -q"], "on_turn_complete": ["ruff check ."],}\n'  # trailing comma


def _write(tmp_path):
    fp = tmp_path / ".rat" / "hooks.json"
    fp.parent.mkdir()
    fp.write_text(BROKEN, encoding="utf-8")
    return fp


def test_adding_a_hook_does_not_wipe_a_broken_file(tmp_path):
    fp = _write(tmp_path)
    with pytest.raises(ValueError):
        hooks.add_hook(tmp_path, "before_apply", "make lint")
    assert fp.read_text(encoding="utf-8") == BROKEN


def test_removing_a_hook_does_not_wipe_a_broken_file(tmp_path):
    fp = _write(tmp_path)
    with pytest.raises(ValueError):
        hooks.remove_hook(tmp_path, "before_apply", "1")
    assert fp.read_text(encoding="utf-8") == BROKEN


def test_broken_file_fails_the_gate_instead_of_skipping_it(tmp_path):
    _write(tmp_path)
    res = hooks.run_hooks("before_apply", tmp_path, changed=True)
    assert len(res) == 1 and not res[0].passed
    assert "hooks.json" in res[0].tail


def test_missing_file_still_means_no_hooks(tmp_path):
    assert hooks.run_hooks("before_apply", tmp_path, changed=True) == []
