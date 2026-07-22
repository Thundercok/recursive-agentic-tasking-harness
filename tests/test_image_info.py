"""Image format and size come from the file header."""
from __future__ import annotations

import re
import struct
import zlib
from pathlib import Path

import pytest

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
    from rat.image_info import _best_quadrant, _color_dist

    red, blue = (255, 0, 0), (0, 0, 255)
    ch, fg, bg = _best_quadrant([red, red, blue, blue])  # top red, bottom blue
    assert ch in ("▀", "▄") and {fg, bg} == {red, blue}
    ch, fg, bg = _best_quadrant([red, blue, red, blue])  # left red, right blue
    assert ch in ("▌", "▐") and {fg, bg} == {red, blue}
    ch, fg, bg = _best_quadrant([red, blue, blue, blue])  # one corner
    assert ch in ("▘", "▟") and {fg, bg} == {red, blue}
    # Uniform cell uses a plain space so Terminal.app has no subpixel hairline seams.
    ch, fg, bg = _best_quadrant([blue, blue, blue, blue])
    assert ch == " " and fg == blue and bg == blue
    # Perceptual weighting: green delta matters more than an equal blue delta.
    assert _color_dist((100, 100, 100), (100, 140, 100)) > _color_dist((100, 100, 100), (100, 100, 140))


@pytest.fixture
def colour_on(monkeypatch):
    """Previews are empty when colour is off (NO_COLOR, TERM=dumb), which rat.style reads once at import."""
    from rat import image_info, style

    monkeypatch.setattr(image_info, "ENABLED", True)
    monkeypatch.setattr(style, "ENABLED", True)
    monkeypatch.setattr(image_info, "RESET", "\033[0m")


def test_preview_aspect_ratio_and_ansi_dedup(tmp_path: Path, colour_on):
    import pytest

    pytest.importorskip("PIL")
    from PIL import Image
    from rat.image_info import render_preview

    wide = tmp_path / "wide.png"
    square = tmp_path / "square.png"
    Image.new("RGB", (400, 200), (30, 60, 120)).save(wide)
    Image.new("RGB", (200, 200), (30, 60, 120)).save(square)

    strip = lambda s: re.sub(r"\x1b\[[0-9;]*m", "", s)  # noqa: E731
    for mode in ("quad", "half"):
        w_rows = render_preview(wide, max_cols=64, max_rows=16, mode=mode).splitlines()
        assert len(w_rows) == 16 and len(strip(w_rows[0])) == 64
        # Solid row should emit only one background SGR + RESET (deduplicated across all 64 cells).
        assert len(re.findall(r"\x1b\[[0-9;]*m", w_rows[0])) == 2
        assert strip(w_rows[0]) == " " * 64

        sq_rows = render_preview(square, max_cols=64, max_rows=16, mode=mode).splitlines()
        assert len(sq_rows) == 16 and len(strip(sq_rows[0])) == 32


def test_braille_is_plain_text_and_fits(tmp_path: Path):
    import pytest

    pytest.importorskip("PIL")
    from rat.image_info import render_braille

    (tmp_path / "a.png").write_bytes(_png(200, 100))
    out = render_braille(tmp_path / "a.png", max_cols=20, max_rows=5)
    rows = out.split("\n")
    assert 1 <= len(rows) <= 5 and all(len(r) <= 20 for r in rows)
    assert "\x1b" not in out and all(0x2800 <= ord(c) <= 0x28FF for c in out.replace("\n", ""))
    assert render_braille(tmp_path / "missing.png") == ""


def test_inline_protocol_detection_and_sequences(tmp_path: Path, monkeypatch, colour_on):
    import pytest

    pytest.importorskip("PIL")
    from rat import image_info as ii

    for k in ("TERM_PROGRAM", "LC_TERMINAL", "KITTY_WINDOW_ID", "TERM"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("TERM_PROGRAM", "Apple_Terminal")
    assert ii.inline_protocol() == ""  # Terminal.app has none
    monkeypatch.setenv("TERM_PROGRAM", "iTerm.app")
    assert ii.inline_protocol() == "iterm2"
    monkeypatch.setenv("TERM_PROGRAM", "ghostty")
    assert ii.inline_protocol() == "kitty"
    from PIL import Image

    Image.new("RGB", (40, 20), (200, 30, 30)).save(tmp_path / "a.png")
    assert ii.render_inline(tmp_path / "a.png", "iterm2").startswith("\x1b]1337;File=inline=1")
    assert ii.render_inline(tmp_path / "a.png", "kitty").startswith("\x1b_Ga=T,f=100,")
    monkeypatch.setenv("TERM_PROGRAM", "iTerm.app")
    assert ii.best_preview(tmp_path / "a.png").startswith("\x1b]1337")
    assert "\x1b" not in ii.best_preview(tmp_path / "a.png", "mono")


def _colours(text: str) -> int:
    """Distinct colours a block preview paints: a flat area is drawn as background only, with no fg code."""
    import re

    return len(set(re.findall(r"[34]8;(5;\d+|2;\d+;\d+;\d+)", text)))


def test_markdown_renders_local_images_via_best_preview(tmp_path: Path, monkeypatch, colour_on):
    import pytest

    pytest.importorskip("PIL")
    from PIL import Image
    from rat.ui.text import _is_narration, render_markdown_ansi

    img = tmp_path / "pic.png"
    im = Image.new("RGB", (40, 20), (20, 20, 40))
    im.paste((240, 220, 80), (8, 4, 32, 16))
    im.save(img)
    (tmp_path / "note.txt").write_text("hello", encoding="utf-8")

    for k in ("TERM_PROGRAM", "LC_TERMINAL", "KITTY_WINDOW_ID", "TERM", "RAT_IMG_PREVIEW"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("TERM_PROGRAM", "Apple_Terminal")

    # Standalone absolute path and file:// URL render colour block previews.
    out = render_markdown_ansi(f"Before.\n\n![chart]({img})\n\nAfter.", width=60)
    assert "Before." in out and "After." in out
    assert _colours(out) >= 2  # the dark card and the yellow box both show

    out_uri = render_markdown_ansi(f"![chart](file://{img})", width=60)
    assert _colours(out_uri) >= 2

    # Relative path inline in a sentence resolves via cwd and appends preview under the paragraph.
    out_inline = render_markdown_ansi("See ![my pic](pic.png) here.", width=60, cwd=tmp_path)
    assert "my pic" in out_inline and _colours(out_inline) >= 2

    # Inline protocol terminals emit their escape sequence directly.
    monkeypatch.setenv("TERM_PROGRAM", "iTerm.app")
    out_iterm = render_markdown_ansi(f"![chart]({img})", width=60)
    assert "\x1b]1337;File=inline=1" in out_iterm

    # RAT_IMG_PREVIEW=mono switches to braille; RAT_IMG_PREVIEW=0 disables previews.
    monkeypatch.setenv("RAT_IMG_PREVIEW", "mono")
    out_mono = render_markdown_ansi(f"![chart]({img})", width=60)
    assert any(0x2800 <= ord(c) <= 0x28FF for c in out_mono)

    monkeypatch.setenv("RAT_IMG_PREVIEW", "0")
    out_off = render_markdown_ansi(f"![chart]({img})", width=60)
    assert "\x1b]1337" not in out_off

    # Code fences, inline code, remote URLs, missing files, and non-images are never rendered as images.
    monkeypatch.setenv("RAT_IMG_PREVIEW", "1")
    monkeypatch.setenv("TERM_PROGRAM", "iTerm.app")
    md_skip = (
        f"```md\n![fenced]({img})\n```\n\n"
        f"Inline `![code]({img})` and ![web](https://example.com/a.png) "
        f"and ![miss]({tmp_path / 'nope.png'}) and ![txt](note.txt)."
    )
    out_skip = render_markdown_ansi(md_skip, width=80, cwd=tmp_path)
    assert "\x1b]1337" not in out_skip
    assert not _is_narration("Here is ![pic](pic.png)")
