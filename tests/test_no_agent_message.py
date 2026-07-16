"""With no agent CLI installed, the error names the CLIs rat looks for, so a first run knows what to install."""
from __future__ import annotations

import pytest

from rat.config import WakeupConfig
from rat.learned_router import LearnedRouter
from rat.outcomes import RuntimeStatus
from rat.routing import choose_agent


def test_no_cli_names_what_to_install(tmp_path):
    cfg = WakeupConfig(state_dir=tmp_path / "s")
    probed = tuple(RuntimeStatus(name, False, None, False, "not found") for name in cfg.default_order)
    with pytest.raises(RuntimeError) as ei:
        choose_agent(cfg, LearnedRouter(tmp_path / "r.json"), probed, "fix the bug")
    msg = str(ei.value)
    for exe in ("claude", "agy", "ollama"):
        assert f"`{exe}`" in msg
    assert "PATH" in msg
