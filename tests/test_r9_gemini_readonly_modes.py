"""Gemini in ask / plan mode must not be allowed to edit files (it ran with auto_edit in every mode)."""
from __future__ import annotations

import pytest

from rat.adapters import get_adapter


@pytest.mark.parametrize("mode", ["ask", "plan", "architect"])
@pytest.mark.parametrize("model", [None, "gemini-2.5-pro"])
def test_read_only_modes_do_not_auto_approve_edits(mode, model):
    adp = get_adapter("gemini", model=model, mode=mode)
    assert adp.approval_mode == "default"
    assert adp.model == model


@pytest.mark.parametrize("mode", ["build", "auto"])
def test_build_mode_still_auto_approves_edits(mode):
    assert get_adapter("gemini", mode=mode).approval_mode == "auto_edit"
