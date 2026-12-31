"""HEIC and TIFF photos attached in the Desk are converted by rat.images.keep, as the CLI does: on macOS with sips,
elsewhere TIFF with Pillow (a dependency). A HEIC that can't be converted here gets a plain message."""
from __future__ import annotations

import base64
import io
import json
from pathlib import Path

import pytest

from rat import images
from rat.desk.archive import post_rat_images
from rat.image_info import image_size

PIL = pytest.importorskip("PIL.Image")


def _tiff(size: tuple[int, int] = (5, 3)) -> bytes:
    buf = io.BytesIO()
    PIL.new("RGB", size, (200, 30, 30)).save(buf, "TIFF")
    return buf.getvalue()


@pytest.fixture()
def no_sips(monkeypatch: pytest.MonkeyPatch) -> None:
    real = images.shutil.which
    monkeypatch.setattr(images.shutil, "which", lambda name, *a, **k: None if name == "sips" else real(name, *a, **k))


def test_keep_converts_a_tiff_without_sips(tmp_path: Path, no_sips: None) -> None:
    src = tmp_path / "scan.tiff"
    src.write_bytes(_tiff())
    kept = images.keep(src, tmp_path / "images")
    assert kept is not None and kept.suffix == ".png"
    assert image_size(kept) == ("png", 5, 3)


def test_the_desk_upload_keeps_a_tiff_as_png(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys, no_sips: None) -> None:
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    post_rat_images({"ext": "tiff", "b64": base64.b64encode(_tiff()).decode()})
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is True, out
    assert out["path"].endswith(".png") and Path(out["path"]).parent == (tmp_path / "state" / "images").resolve()


def test_a_heic_that_cannot_be_converted_says_so_plainly(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys, no_sips: None) -> None:
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    post_rat_images({"ext": "heic", "b64": base64.b64encode(b"\x00\x00\x00\x18ftypheic" + b"\x00" * 40).decode()})
    out = json.loads(capsys.readouterr().out)
    assert out["ok"] is False
    assert "HEIC" in out["error"] and "JPEG" in out["error"]
