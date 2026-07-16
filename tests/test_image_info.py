"""Image format and size come from the file header."""
from __future__ import annotations

import re
import struct
import zlib
from pathlib import Path

from rat.image_info import image_size


def _png(w: int, h: int) -> bytes:
    def chunk(t: bytes, d: bytes) -> bytes:
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IEND", b"")


def test_png_gif_bmp(tmp_path: Path):
    (tmp_path / "a.png").write_bytes(_png(30, 20))
    (tmp_path / "a.gif").write_bytes(b"GIF89a" + struct.pack("<HH", 7, 9) + b"\0" * 10)
    (tmp_path / "a.bmp").write_bytes(b"BM" + b"\0" * 16 + struct.pack("<ii", 11, -13) + b"\0" * 10)
    assert image_size(tmp_path / "a.png") == ("png", 30, 20)
    assert image_size(tmp_path / "a.gif") == ("gif", 7, 9)
    assert image_size(tmp_path / "a.bmp") == ("bmp", 11, 13)


def test_jpeg_skips_other_segments(tmp_path: Path):
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\0" + b"\0" * 9
    sof = b"\xff\xc0" + struct.pack(">H", 11) + b"\x08" + struct.pack(">HH", 40, 50) + b"\x01\x01\x11\x00"
    (tmp_path / "a.jpg").write_bytes(b"\xff\xd8" + app0 + sof)
    assert image_size(tmp_path / "a.jpg") == ("jpeg", 50, 40)


def test_webp_lossless_and_junk(tmp_path: Path):
    bits = (31) | (15 << 14)  # 32 x 16
    body = b"VP8L" + struct.pack("<I", 5) + b"\x2f" + struct.pack("<I", bits)
    (tmp_path / "a.webp").write_bytes(b"RIFF" + struct.pack("<I", len(body) + 4) + b"WEBP" + body)
    (tmp_path / "bad.png").write_bytes(b"not an image")
    assert image_size(tmp_path / "a.webp") == ("webp", 32, 16)
    assert image_size(tmp_path / "bad.png") is None
    assert image_size(tmp_path / "missing.png") is None


def test_preview_fits_in_both_modes(tmp_path: Path):
    import pytest

    pytest.importorskip("PIL")
    from rat.image_info import render_preview

    (tmp_path / "a.png").write_bytes(_png(200, 100))
    for mode in ("quad", "half"):
        out = render_preview(tmp_path / "a.png", max_cols=20, max_rows=5, mode=mode)
        rows = out.split("\n")
        assert 1 <= len(rows) <= 5
        assert all(len(re.sub(r"\x1b\[[0-9;]*m", "", r)) <= 20 for r in rows)
    assert render_preview(tmp_path / "missing.png") == ""


def test_quadrant_split_picks_the_right_glyph():
    from rat.image_info import _best_quadrant

    red, blue = (255, 0, 0), (0, 0, 255)
    ch, fg, bg = _best_quadrant([red, red, blue, blue])  # top red, bottom blue
    assert ch in ("▀", "▄") and {fg, bg} == {red, blue}
    ch, fg, bg = _best_quadrant([red, blue, red, blue])  # left red, right blue
    assert ch in ("▌", "▐") and {fg, bg} == {red, blue}
    ch, fg, bg = _best_quadrant([red, blue, blue, blue])  # one corner
    assert ch in ("▘", "▟") and {fg, bg} == {red, blue}
