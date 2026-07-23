"""/agent opens on the chat's own model, so Enter keeps it; empty lanes go to the bottom; every row fits the window."""
from __future__ import annotations

import asyncio
import re
import sys
from pathlib import Path

import pytest
from prompt_toolkit.application import create_app_session
from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.output import DummyOutput

from rat import picker
from rat.config import WakeupConfig
from rat.outcomes import RuntimeStatus
from rat.session import SessionConfig, SessionManager
from rat.store import WorkspaceStore
from rat.ui.theme import _vis_len

ENTER, ESC = "\r", "\x1b"


def _lane(name: str, d7: float | None = 60.0, h5: float | None = 80.0, *, available: bool = True) -> RuntimeStatus:
    healthy = available and all(v is None or v >= 10 for v in (d7, h5))
    note = "ready" if healthy else ("0% included -> burning credits" if d7 is not None and d7 <= 0 else "quota low (7d ~4%)")
    return RuntimeStatus(name, available, f"/x/{name}" if available else None, healthy, note, d7_rem=d7, h5_rem=h5)


class _Engine:
    def __init__(self, store, lanes) -> None:
        self.store, self.lanes, self.cfg = store, lanes, store.cfg

    def probe_runtimes(self):
        return self.lanes


@pytest.fixture
def palette(tmp_path: Path, monkeypatch):
    """open(cfg, lanes, keys) -> (the chosen config, the frames drawn as plain text)."""
    monkeypatch.setenv("COLUMNS", "80")
    monkeypatch.setattr(picker, "list_ollama_models", lambda: ["qwen3:4b-instruct"])
    monkeypatch.setattr(sys.stdin, "isatty", lambda: True, raising=False)
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True, raising=False)
    real_ansi = picker.ANSI
    store = WorkspaceStore(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(store, store.load_state())
    proj = tmp_path / "p"
    proj.mkdir()

    def _open(cfg: SessionConfig, lanes, keys: list[str]):
        frames: list[str] = []

        def _spy(text: str):
            frames.append(re.sub(r"\x1b\[[0-9;]*m", "", text))
            return real_ansi(text)

        monkeypatch.setattr(picker, "ANSI", _spy)
        sm.set_config(proj, "c", cfg)

        async def _run():
            with create_pipe_input() as inp, create_app_session(input=inp, output=DummyOutput()):
                task = asyncio.ensure_future(picker.inline_agent_palette_async(_Engine(store, lanes), sm, proj, "c"))
                for k in keys:
                    await asyncio.sleep(0.01)
                    inp.send_text(k)
                return await asyncio.wait_for(task, 10)

        return asyncio.run(_run()), frames

    _open.sessions = sm
    return _open


READY = (_lane("agy-claude"), _lane("agy-gemini"), _lane("agy-orch"), _lane("claude"), _lane("ollama", None, None))
AGY_EMPTY = (_lane("agy-claude", 0.0, 0.0), _lane("agy-gemini"), _lane("agy-orch", 0.0, 0.0), _lane("claude", 19.0),
             _lane("ollama", None, None))


DOWN = "\x1b[B"


def _rows(frame: str) -> list[str]:
    return frame.split("\n")[2:]


def _lane_order(frames: list[str]) -> list[str]:
    """The lane under the cursor, frame by frame, each lane once: the list's order when the cursor walked down it."""
    under = [r[4:].split()[0] for f in frames for r in _rows(f) if r.startswith("  ▸")]
    return list(dict.fromkeys(under))


@pytest.mark.parametrize("cfg", [
    SessionConfig("claude", "sonnet", "build", "high"),
    SessionConfig("claude_code", "sonnet", "build", "high"),
    SessionConfig("claude", "my-own-model-id", "build", "high"),  # not in the list
    SessionConfig(None, None, "build", "medium"),
])
def test_enter_right_away_keeps_the_current_model(palette, cfg) -> None:
    got, frames = palette(cfg, READY, [ENTER])
    assert (got.agent, got.model, got.mode, got.effort) == (
        "claude" if cfg.agent else None, cfg.model, cfg.mode, cfg.effort)
    assert any(r.startswith("  ▸*") for r in _rows(frames[0]))


def test_clearing_the_filter_goes_back_to_the_current_model(palette) -> None:
    got, _ = palette(SessionConfig("claude", "sonnet", "build", "high"), READY, ["g", "\x7f", ENTER])
    assert (got.agent, got.model) == ("claude", "sonnet")


def test_empty_lanes_come_after_every_lane_you_can_use(palette) -> None:
    _, frames = palette(SessionConfig(None, None, "build", "medium"), AGY_EMPTY, [DOWN] * 45 + [ESC])
    assert _lane_order(frames) == ["auto", "agy-gemini", "claude", "ollama", "agy-claude", "agy-orch", "custom..."]


def test_the_lanes_other_models_are_in_view_when_it_opens(palette) -> None:
    _, frames = palette(SessionConfig("claude", "sonnet", "build", "medium"), AGY_EMPTY, [ESC])
    shown = "\n".join(r for r in _rows(frames[0]) if r[4:].startswith("claude "))
    assert all(m in shown.lower() for m in ("sonnet", "opus", "haiku")) and len(_rows(frames[0])) <= 12


def test_a_low_lane_shows_the_window_that_stops_you(palette) -> None:
    lanes = (_lane("agy-claude", 0.0, 0.0), _lane("agy-gemini", 50.0, 3.0), _lane("claude", 19.0, 100.0))
    _, frames = palette(SessionConfig(None, None, "build", "medium"), lanes, [DOWN] * 45 + [ESC])
    text = "\n".join(frames)
    assert "· 0% 7d left" in text and "· 3% 5h left" in text and "· 19% 7d left" in text
    assert "· 0% 5h left" not in text


def test_a_low_lane_is_not_an_empty_lane(palette) -> None:
    low = (_lane("agy-claude", 4.0), _lane("agy-gemini"), _lane("agy-orch"), _lane("claude"), _lane("ollama", None, None))
    _, frames = palette(SessionConfig(None, None, "build", "medium"), low, [ENTER])
    assert _rows(frames[0])[1][4:].startswith("agy-claude") and "4%" in _rows(frames[0])[1]


def test_a_lane_that_is_not_installed_stays_last(palette) -> None:
    lanes = (_lane("agy-claude", available=False), _lane("agy-gemini"), _lane("agy-orch", 0.0), _lane("claude"),
             _lane("ollama", None, None))
    _, frames = palette(SessionConfig(None, None, "build", "medium"), lanes, [DOWN] * 45 + [ESC])
    assert _lane_order(frames)[-3:] == ["agy-orch", "agy-claude", "custom..."]


@pytest.mark.parametrize("cols", [80, 60])
def test_every_row_fits_the_window(palette, monkeypatch, cols) -> None:
    monkeypatch.setenv("COLUMNS", str(cols))
    palette.sessions.state.recent_models = {"agy-claude": ["a-very-long-model-name-" * 5]}
    _, frames = palette(SessionConfig("agy-claude", None, "build", "medium"), AGY_EMPTY, ["\x1b[A"] * 8 + [ENTER])
    assert len(frames) > 4
    too_wide = [ln for f in frames for ln in f.split("\n") if _vis_len(ln) >= cols]
    assert too_wide == []
