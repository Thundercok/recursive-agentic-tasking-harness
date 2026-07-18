"""One lane table (rat.lanes) feeds the probed runtimes, the pin aliases, the /model suggestions and the adapter
defaults, so a lane added in one place shows up everywhere (agy-orch was missing from /model; codex could not be pinned)."""
from __future__ import annotations

from pathlib import Path

import pytest

import rat.engine as engine_mod

from rat import adapters
from rat.config import DEFAULT_ORDER, LANE_CHAT_CAPS, RUNTIME_BINARIES, WakeupConfig
from rat.lanes import ALIASES, LANES, canonical, lane
from rat.ui.theme import RUNTIME_MODELS

LANE_NAMES = [ln.name for ln in LANES]
PICKABLE = [ln.name for ln in LANES if ln.pickable]


def test_agy_orch_has_model_suggestions() -> None:
    assert adapters.DEFAULT_AGY_ORCH_MODEL in RUNTIME_MODELS["agy-orch"]


def test_model_suggestions_cover_every_pickable_lane() -> None:
    assert list(RUNTIME_MODELS) == PICKABLE


@pytest.mark.parametrize("name", PICKABLE)
def test_every_pickable_lane_offers_default_first(name: str) -> None:
    assert RUNTIME_MODELS[name][0] == "default"


@pytest.mark.parametrize("name", LANE_NAMES)
def test_every_lane_has_an_adapter(name: str) -> None:
    adapters.adapter_class(name)


@pytest.mark.parametrize("name", sorted({*RUNTIME_BINARIES, *DEFAULT_ORDER, *LANE_CHAT_CAPS}))
def test_config_names_only_known_lanes(name: str) -> None:
    lane(name)


def test_probed_binaries_agree_with_the_lane_table() -> None:
    for name, binary in RUNTIME_BINARIES.items():
        assert lane(name).binary == binary


def test_adapter_defaults_come_from_the_lane_table() -> None:
    assert adapters.DEFAULT_AGY_CLAUDE_MODEL == lane("agy-claude").default_model
    assert adapters.DEFAULT_AGY_GEMINI_MODEL == lane("agy-gemini").default_model
    assert adapters.DEFAULT_AGY_ORCH_MODEL == lane("agy-orch").default_model
    assert adapters.DEFAULT_AGY_CHEAP_MODEL == lane("agy-cheap").default_model


def test_unknown_lane_is_refused() -> None:
    with pytest.raises(KeyError):
        lane("nope")


@pytest.mark.parametrize("name", LANE_NAMES)
def test_every_lane_can_be_pinned(name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # codex was offered by /model but `/agent codex` failed: it was never probed, so routing called it unknown.
    monkeypatch.setattr("shutil.which", lambda b: f"/usr/bin/{b}")
    eng = engine_mod.WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    if name == "codex":  # a placeholder adapter: known to routing, refused with why instead of run
        with pytest.raises(RuntimeError, match="not supported"):
            eng.choose_agent(preferred=name)
        return
    assert eng.choose_agent(preferred=name).agent == name


@pytest.mark.parametrize("alias", sorted(ALIASES))
def test_pin_aliases_name_lanes_with_the_same_adapter(alias: str) -> None:
    assert adapters.adapter_class(alias) is adapters.adapter_class(canonical(alias))


@pytest.mark.parametrize("alias", sorted(set(adapters.ADAPTER_ALIASES) - set(LANE_NAMES)))
def test_every_adapter_alias_is_a_pin_alias(alias: str) -> None:
    assert alias in ALIASES
