"""A damaged file or an odd shape is skipped, as it was before the silent excepts were narrowed."""
from __future__ import annotations

import importlib.metadata
import json
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.store import WorkspaceStore


def test_version_without_an_installed_package(monkeypatch):
    from rat.cli import _version

    def missing(name):
        raise importlib.metadata.PackageNotFoundError(name)

    monkeypatch.setattr(importlib.metadata, "version", missing)
    assert _version()[0].isdigit()


@pytest.mark.parametrize("state", [{"active_chats": [1]}, {"conversation_ids": 3, "active_chats": "x"}, {"recent_projects": {"a": 1}},
                                   {"queued_messages": 5, "chat_configs": [1]}])
def test_a_state_file_of_the_wrong_shape(tmp_path: Path, state: dict):
    cfg = WakeupConfig(state_dir=tmp_path)
    cfg.state_file.write_text(json.dumps(state), encoding="utf-8")
    assert WorkspaceStore(cfg).load_state() is not None


@pytest.mark.parametrize("limits", ["[]", "3", '"x"', '{"updated_at": "soon"}'])
def test_a_limits_file_of_the_wrong_shape(tmp_path: Path, limits: str):
    from rat.probe import probe_runtimes

    cfg = WakeupConfig(state_dir=tmp_path)
    cfg.claude_limits_file.write_text(limits, encoding="utf-8")
    assert probe_runtimes(cfg, WorkspaceStore(cfg))


@pytest.mark.parametrize("event", [{}, {"rate_limit_info": 5}, {"rate_limit_info": {"windows": [1]}}, {"rate_limit_info": {"unified": "x"}}])
def test_an_odd_limits_event(tmp_path: Path, monkeypatch, event: dict):
    from rat.adapters.claude_code import _save_claude_limits

    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path))
    _save_claude_limits(event)


@pytest.mark.parametrize("kind", ["bomb", "chunk", "short"])
def test_an_image_that_cannot_be_read_has_no_preview(tmp_path: Path, monkeypatch, kind: str):
    image = pytest.importorskip("PIL.Image")
    from rat import image_info

    p = tmp_path / "a.png"
    image.new("RGB", (40, 40), "red").save(p)
    raw = p.read_bytes()
    if kind == "bomb":
        monkeypatch.setattr(image, "MAX_IMAGE_PIXELS", 10)
    elif kind == "chunk":
        p.write_bytes(raw[:40] + b"\xff\xff\xff\xff" + raw[44:])
    else:
        p.write_bytes(raw[: len(raw) // 2])
    assert image_info.render_preview(p) == "" and image_info.render_braille(p) == ""
    assert image_info.render_inline(p, "kitty") == ""
