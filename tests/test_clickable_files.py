from __future__ import annotations

import re
from pathlib import Path

from rat.ui import text
from rat.ui.text import _image_spans_to_previews, file_link, render_markdown_ansi
from rat.ui.theme import _vis_len
from tests.test_turn_card import _card, _diff, _outcome

# a real 1x1 PNG, so rat.image_info can read its size
_PNG_1X1 = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000d49444154789c6360f8cfc0f01f0005000201a5f6d1fd0000000049454e44ae426082"
)


class _Tty:
    def isatty(self) -> bool:
        return True

    def write(self, s: str) -> int:
        return len(s)

    def flush(self) -> None:
        pass


def _as_tty(monkeypatch) -> None:
    import sys

    monkeypatch.setattr(sys, "stdout", _Tty())
    monkeypatch.delenv("RAT_LINKS", raising=False)


def test_file_link_is_plain_when_not_a_terminal(tmp_path: Path) -> None:
    assert file_link("a.py", tmp_path / "a.py") == "a.py"


def test_file_link_wraps_label_in_osc8_on_a_terminal(tmp_path: Path, monkeypatch) -> None:
    _as_tty(monkeypatch)
    link = file_link("a.py", tmp_path / "a.py")
    assert link.startswith("\x1b]8;;file://") and link.endswith("\x1b]8;;\x1b\\")
    assert "a.py" in link
    assert _vis_len(link) == len("a.py")


def test_rat_links_zero_turns_links_off(tmp_path: Path, monkeypatch) -> None:
    _as_tty(monkeypatch)
    monkeypatch.setenv("RAT_LINKS", "0")
    assert file_link("a.py", tmp_path / "a.py") == "a.py"


def test_card_rows_keep_their_width_with_links(monkeypatch) -> None:
    diff = _diff(("src/app.py", 3, 1), ("docs/readme.md", 1, 0))
    plain = [_vis_len(ln) for ln in _card(_outcome(diff)).split("\n")]
    _as_tty(monkeypatch)
    linked = _card(_outcome(diff)).split("\n")
    assert "\x1b]8;;file://" in "\n".join(linked)
    assert [_vis_len(ln) for ln in linked] == plain


def test_reply_image_span_becomes_preview_when_file_exists(tmp_path: Path) -> None:
    (tmp_path / "shot.png").write_bytes(_PNG_1X1)
    out = _image_spans_to_previews("see `shot.png` here", tmp_path)
    assert "![shot.png](shot.png)" in out


def test_reply_image_span_stays_text_when_file_missing(tmp_path: Path) -> None:
    out = _image_spans_to_previews("see `missing.png`", tmp_path)
    assert out == "see `missing.png`"


def test_reply_image_inside_code_fence_is_not_previewed(tmp_path: Path) -> None:
    (tmp_path / "shot.png").write_bytes(_PNG_1X1)
    src = "```\n`shot.png`\n```"
    assert _image_spans_to_previews(src, tmp_path) == src


def test_reply_renders_a_preview_for_referenced_image(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "shot.png").write_bytes(_PNG_1X1)
    monkeypatch.setattr(text, "_render_md_image", lambda fp, mode, cols: "PREVIEW-ART")
    monkeypatch.delenv("RAT_IMG_PREVIEW", raising=False)
    out = render_markdown_ansi("Here is the shot: `shot.png`", 80, cwd=tmp_path)
    assert "PREVIEW-ART" in re.sub(r"\x1b\[[0-9;]*m", "", out)
