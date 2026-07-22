"""Show a document or image inside the terminal, so /open does not need another app.

- .docx: plain text from the file's own XML (stdlib only), first lines printed.
- images: the markdown image preview (rat.ui.text._render_md_image); off when RAT_IMG_PREVIEW=0.
- anything else: returns False and the caller falls back to the system viewer.
"""
from __future__ import annotations

import os
import shutil
import textwrap
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from rat.style import BOLD, C_MUTED, C_TEXT, RESET

_W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
DOCX_MAX_LINES = 60


def _paragraphs(el: ET.Element):
    """Every w:p in document order, skipping mc:Fallback copies (a text box is stored twice, once per branch)."""
    for child in el:
        if child.tag.endswith("}Fallback"):
            continue
        if child.tag == f"{_W_NS}p":
            yield child
        else:
            yield from _paragraphs(child)


def _para_text(para: ET.Element) -> str:
    """Text of a paragraph's own runs; text-box contents are listed as their own paragraphs."""
    parts: list[str] = []

    def rec(el: ET.Element) -> None:
        for c in el:
            if c.tag.endswith("}Fallback") or c.tag == f"{_W_NS}txbxContent":
                continue
            if c.tag == f"{_W_NS}t":
                parts.append(c.text or "")
            else:
                rec(c)

    rec(para)
    return "".join(parts)


def docx_blocks(path: Path) -> list[tuple[str, bool]]:
    """(text, is_heading) per paragraph in word/document.xml, in order. Raises ValueError for a file that is not a docx."""
    try:
        with zipfile.ZipFile(path) as zf:
            xml = zf.read("word/document.xml")
    except (KeyError, zipfile.BadZipFile) as exc:
        raise ValueError(f"not a readable .docx: {exc}") from exc
    root = ET.fromstring(xml)
    out: list[tuple[str, bool]] = []
    for para in _paragraphs(root):
        text = _para_text(para)
        style = para.find(f"{_W_NS}pPr/{_W_NS}pStyle")
        heading = style is not None and style.get(f"{_W_NS}val", "").lower().startswith(("heading", "title"))
        out.append((text.strip(), heading))
    return out


def docx_paragraphs(path: Path) -> list[str]:
    """Paragraph text only, in order."""
    return [t for t, _ in docx_blocks(path)]


def show_inline(path: Path) -> bool:
    """Print the file in the terminal if it can be shown there. False means: use the system viewer instead."""
    suffix = path.suffix.lower()
    if suffix == ".docx":
        try:
            blocks = [(t, h) for t, h in docx_blocks(path) if t]
        except ValueError as exc:
            print(f"{C_MUTED}  {exc}{RESET}")
            return True
        width = max(40, shutil.get_terminal_size((100, 24)).columns - 4)
        shown = blocks[:DOCX_MAX_LINES]
        print(f"{C_MUTED}  ── {path.name} · {len(blocks)} paragraphs ──{RESET}")
        for text, heading in shown:
            for line in textwrap.wrap(text, width) or [""]:
                print(f"  {BOLD}{C_TEXT}{line}{RESET}" if heading else f"  {line}")
        if len(blocks) > len(shown):
            print(f"{C_MUTED}  … {len(blocks) - len(shown)} more paragraphs (/open opens it in your app){RESET}")
        return True
    if suffix in _IMAGE_EXTS and os.environ.get("RAT_IMG_PREVIEW", "1").strip() != "0":
        from rat.ui.text import _render_md_image

        from rat.image_info import image_size

        cols = shutil.get_terminal_size((100, 24)).columns
        preview = _render_md_image(path, os.environ.get("RAT_IMG_PREVIEW", "1").strip().lower(), cols)
        if preview:
            size = image_size(path)
            dims = f" · {size[1]}×{size[2]} {size[0]}" if size else ""
            print(f"{C_MUTED}  ── {path.name}{dims} ──{RESET}")
            print(preview)
            return True
    return False
