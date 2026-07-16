"""Format and pixel size of an image, read from its header (no Pillow needed)."""
from __future__ import annotations

import struct
import os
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


# Quadrant glyph for a 2x2 cell, indexed by which pixels are "foreground": TL=1, TR=2, BL=4, BR=8.
_QUAD = " ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█"


def _truecolor() -> bool:
    if os.environ.get("COLORTERM", "").lower() in ("truecolor", "24bit"):
        return True
    if os.environ.get("TERM_PROGRAM") == "Apple_Terminal":  # Terminal.app gained 24-bit colour in macOS 26 (Darwin 25)
        try:
            return int(os.uname().release.split(".")[0]) >= 25
        except (ValueError, AttributeError):
            return False
    return False


def default_mode() -> str:
    """Sharpest mode the terminal can show: quadrants need 24-bit colour in Terminal.app to look right."""
    return "half" if os.environ.get("TERM_PROGRAM") == "Apple_Terminal" and not _truecolor() else "quad"


def _c256(c: tuple[int, int, int]) -> int:
    """Nearest xterm-256 colour: 6x6x6 cube or the grey ramp, whichever is closer."""
    lv = (0, 95, 135, 175, 215, 255)
    ci = [min(range(6), key=lambda i: abs(lv[i] - v)) for v in c]
    cube = (16 + 36 * ci[0] + 6 * ci[1] + ci[2], tuple(lv[i] for i in ci))
    g = min(23, max(0, round((sum(c) / 3 - 8) / 10)))
    grey = (232 + g, (8 + 10 * g,) * 3)
    d = lambda rgb: sum((a - b) ** 2 for a, b in zip(rgb, c))  # noqa: E731
    return cube[0] if d(cube[1]) <= d(grey[1]) else grey[0]


def _sgr_rgb(fg: tuple[int, int, int], bg: tuple[int, int, int]) -> str:
    if _truecolor():
        return f"\x1b[38;2;{fg[0]};{fg[1]};{fg[2]};48;2;{bg[0]};{bg[1]};{bg[2]}m"
    return f"\x1b[38;5;{_c256(fg)};48;5;{_c256(bg)}m"  # Terminal.app has no 24-bit colour


def _mean(px: list[tuple[int, int, int]]) -> tuple[int, int, int]:
    n = len(px)
    return (sum(p[0] for p in px) // n, sum(p[1] for p in px) // n, sum(p[2] for p in px) // n)


def _best_quadrant(cell: list[tuple[int, int, int]]) -> tuple[str, tuple[int, int, int], tuple[int, int, int]]:
    """Split a 2x2 cell into the two flat colours that fit it best, and the glyph that draws that split."""
    best = None
    for mask in range(1, 8):  # 8..15 are the same splits with fg/bg swapped
        fg_px = [cell[i] for i in range(4) if mask >> i & 1]
        bg_px = [cell[i] for i in range(4) if not mask >> i & 1]
        fg, bg = _mean(fg_px), _mean(bg_px)
        err = sum(sum((a - b) ** 2 for a, b in zip(p, fg)) for p in fg_px) + \
            sum(sum((a - b) ** 2 for a, b in zip(p, bg)) for p in bg_px)
        if best is None or err < best[0]:
            best = (err, mask, fg, bg)
    _, mask, fg, bg = best
    return _QUAD[mask], fg, bg


def render_preview(path: Path, max_cols: int = 64, max_rows: int = 16, mode: str = "quad") -> str:
    """The image as coloured block characters, for terminals with no image protocol.

    mode "quad" fits four pixels per character (sharper); "half" uses two (works with any font).
    Empty when NO_COLOR is set, Pillow is missing or the file cannot be decoded."""
    if not ENABLED:
        return ""
    try:
        from PIL import Image
    except ImportError:
        return ""
    px_per_col = 2
    px_per_row = 2  # both modes: a text row is two pixels tall
    try:
        with Image.open(path) as im:
            im = im.convert("RGBA")
            w, h = im.size
            if w < 1 or h < 1:
                return ""
            scale = min(max_cols * px_per_col / w, max_rows * px_per_row / h, 1.0)
            tw = max(2, round(w * scale))
            th = max(2, round(h * scale))
            if mode == "half":
                tw = max(1, round(tw / 2))  # one pixel per column
            else:
                tw += tw % 2
            th += th % 2
            im = im.resize((tw, th), Image.LANCZOS)
            card = Image.new("RGBA", im.size, (24, 24, 24, 255))  # transparent pixels sit on a dark card
            px = Image.alpha_composite(card, im).convert("RGB").load()
            lines = []
            if mode == "half":
                for y in range(0, th, 2):
                    cells = [_sgr_rgb(px[x, y], px[x, y + 1]) + "▀" for x in range(tw)]
                    lines.append("".join(cells) + RESET)
            else:
                for y in range(0, th, 2):
                    cells = []
                    for x in range(0, tw, 2):
                        ch, fg, bg = _best_quadrant([px[x, y], px[x + 1, y], px[x, y + 1], px[x + 1, y + 1]])
                        cells.append(_sgr_rgb(fg, bg) + ch)
                    lines.append("".join(cells) + RESET)
            return "\n".join(lines)
    except Exception:
        return ""


_BAYER = ((0, 8, 2, 10), (12, 4, 14, 6), (3, 11, 1, 9), (15, 7, 13, 5))
_BRAILLE_BITS = ((0, 0, 1), (0, 1, 2), (0, 2, 4), (1, 0, 8), (1, 1, 16), (1, 2, 32), (0, 3, 64), (1, 3, 128))


def render_braille(path: Path, max_cols: int = 64, max_rows: int = 16) -> str:
    """The image as braille dots (2x4 per character, ordered dithering): plain text, no colour codes.

    Empty when Pillow is missing or the file cannot be decoded."""
    try:
        from PIL import Image
    except ImportError:
        return ""
    try:
        with Image.open(path) as im:
            im = im.convert("RGBA")
            card = Image.new("RGBA", im.size, (0, 0, 0, 255))
            im = Image.alpha_composite(card, im).convert("L")
            w, h = im.size
            if w < 1 or h < 1:
                return ""
            scale = min(max_cols * 2 / w, max_rows * 4 / h, 1.0)
            tw = max(2, round(w * scale))
            th = max(4, round(h * scale))
            tw += tw % 2
            th += -th % 4
            im = im.resize((tw, th), Image.LANCZOS)
            px = im.load()
            lo = min(im.getdata())
            hi = max(im.getdata())
            span = max(1, hi - lo)
            lines = []
            for cy in range(0, th, 4):
                row = ""
                for cx in range(0, tw, 2):
                    m = 0
                    for dx, dy, bit in _BRAILLE_BITS:
                        x, y = cx + dx, cy + dy
                        lum = (px[x, y] - lo) / span  # stretch so the darkest pixel is blank
                        if lum < 0.08:  # resampling ripple on a flat background
                            continue
                        if lum > (_BAYER[y % 4][x % 4] + 0.5) / 16:
                            m |= bit
                    row += chr(0x2800 + m)
                lines.append(row.rstrip("\u2800"))
            return "\n".join(lines)
    except Exception:
        return ""


def inline_protocol() -> str:
    """Which real inline-image protocol this terminal speaks: "iterm2", "kitty" or "" (Terminal.app has none)."""
    if not ENABLED:
        return ""
    env = os.environ
    if env.get("TERM_PROGRAM") in ("iTerm.app", "WezTerm") or env.get("LC_TERMINAL") == "iTerm2":
        return "iterm2"
    if env.get("KITTY_WINDOW_ID") or env.get("TERM") == "xterm-kitty" or env.get("TERM_PROGRAM") == "ghostty":
        return "kitty"
    return ""


def render_inline(path: Path, protocol: str, max_px: int = 480) -> str:
    """Escape sequence that draws the real image (downscaled to max_px) in an iTerm2/kitty-style terminal."""
    import base64
    import io

    try:
        from PIL import Image
    except ImportError:
        return ""
    try:
        with Image.open(path) as im:
            im = im.convert("RGBA")
            im.thumbnail((max_px, max_px), Image.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, "PNG")
    except Exception:
        return ""
    data = base64.b64encode(buf.getvalue()).decode("ascii")
    if protocol == "iterm2":
        return f"\x1b]1337;File=inline=1;width=auto;preserveAspectRatio=1:{data}\x07"
    if protocol == "kitty":
        chunks = [data[i:i + 4096] for i in range(0, len(data), 4096)]
        out = []
        for i, c in enumerate(chunks):
            head = "a=T,f=100," if i == 0 else ""
            out.append(f"\x1b_G{head}m={0 if i == len(chunks) - 1 else 1};{c}\x1b\\")
        return "".join(out)
    return ""


def best_preview(path: Path, pmode: str = "auto", max_cols: int = 64, max_rows: int = 16) -> str:
    """One preview string for a terminal. pmode: auto | mono | half | block (auto picks a real protocol first)."""
    if pmode == "mono":
        return render_braille(path, max_cols, max_rows)
    if pmode == "auto":
        proto = inline_protocol()
        if proto:
            seq = render_inline(path, proto)
            if seq:
                return seq
    return render_preview(path, max_cols, max_rows, "half" if pmode == "half" else default_mode())
