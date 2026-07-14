"""@file followed by sentence punctuation, or inside brackets, still attaches the file."""
from __future__ import annotations

from pathlib import Path

from rat.token_diet_surgical import expand_surgical_attachments


def test_punctuation_around_at_file(tmp_path: Path):
    (tmp_path / "m.py").write_text("x = 1\n")
    (tmp_path / "v1.").mkdir()
    (tmp_path / "notes.").write_text("dot name\n")
    for p in ("look at @m.py.", "why does @m.py fail?", "is @m.py!", "(see @m.py)", "[@m.py]", "@m.py:1-1.",
              "use @m.py#x."):
        r = expand_surgical_attachments(p, tmp_path)
        assert [a[0].name for a in r.attached] == ["m.py"], p
    r = expand_surgical_attachments("read @notes.", tmp_path)
    assert [a[0].name for a in r.attached] == ["notes."]
