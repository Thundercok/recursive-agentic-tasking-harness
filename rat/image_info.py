"""Format and pixel size of an image, read from its header (no Pillow needed)."""
from __future__ import annotations

import struct
from pathlib import Path

from rat.style import ENABLED, RESET


def image_size(path: Path) -> tuple[str, int, int] | None:
    """(format, width, height), or None when the header is not a readable png/jpeg/gif/webp/bmp."""
    try:
        with path.open("rb") as f:
            head = f.read(32)
            if head[:8] == b"\x89PNG\r\n\x1a\n" and len(head) >= 24:
                w, h = struct.unpack(">II", head[16:24])
                return "png", w, h
            if head[:6] in (b"GIF87a", b"GIF89a") and len(head) >= 10:
                w, h = struct.unpack("<HH", head[6:10])
                return "gif", w, h
            if head[:2] == b"BM" and len(head) >= 26:
                w, h = struct.unpack("<ii", head[18:26])
                return "bmp", abs(w), abs(h)
            if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
                kind = head[12:16]
                if kind == b"VP8X" and len(head) >= 30:
                    return "webp", int.from_bytes(head[24:27], "little") + 1, int.from_bytes(head[27:30], "little") + 1
                if kind == b"VP8L" and len(head) >= 25:
                    bits = int.from_bytes(head[21:25], "little")
                    return "webp", (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
                if kind == b"VP8 ":
                    f.seek(26)
                    w, h = struct.unpack("<HH", f.read(4))
                    return "webp", w & 0x3FFF, h & 0x3FFF
                return None
            if head[:2] == b"\xff\xd8":
                f.seek(2)
                while True:
                    b = f.read(1)
                    while b and b != b"\xff":
                        b = f.read(1)
                    while b == b"\xff":
                        b = f.read(1)
                    if not b:
                        return None
                    m = b[0]
                    if m in (0x01, *range(0xD0, 0xDA)):
                        continue
                    seg = f.read(2)
                    if len(seg) < 2:
                        return None
                    n = struct.unpack(">H", seg)[0]
                    if 0xC0 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC):
                        data = f.read(5)
                        if len(data) < 5:
                            return None
                        h, w = struct.unpack(">HH", data[1:5])
                        return "jpeg", w, h
                    f.seek(n - 2, 1)
    except (OSError, struct.error):
        return None
    return None


def render_preview(path: Path, max_cols: int = 48, max_rows: int = 12) -> str:
    """The image as coloured half-blocks (two pixel rows per text row), for terminals with no image protocol.

    Empty when NO_COLOR is set, Pillow is missing or the file cannot be decoded."""
    if not ENABLED:
        return ""
    try:
        from PIL import Image
    except ImportError:
        return ""
    try:
        with Image.open(path) as im:
            im = im.convert("RGBA")
            w, h = im.size
            if w < 1 or h < 1:
                return ""
            scale = min(max_cols / w, (max_rows * 2) / h, 1.0)
            tw, th = max(1, round(w * scale)), max(2, round(h * scale))
            im = im.resize((tw, th + th % 2))
            bg = Image.new("RGBA", im.size, (24, 24, 24, 255))  # transparent pixels sit on a dark card
            px = Image.alpha_composite(bg, im).convert("RGB").load()
            lines = []
            for y in range(0, im.size[1], 2):
                cells = []
                for x in range(im.size[0]):
                    r1, g1, b1 = px[x, y]
                    r2, g2, b2 = px[x, y + 1]
                    cells.append(f"\x1b[38;2;{r1};{g1};{b1};48;2;{r2};{g2};{b2}m▀")
                lines.append("".join(cells) + RESET)
            return "\n".join(lines)
    except Exception:
        return ""
