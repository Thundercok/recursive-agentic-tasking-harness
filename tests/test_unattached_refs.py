"""A `@name` that did not load is reported with a reason instead of vanishing."""
from __future__ import annotations

from pathlib import Path

from rat.token_diet_surgical import expand_surgical_attachments, unattached_refs


def test_missing_folder_and_loaded(tmp_path: Path):
    (tmp_path / "ok.py").write_text("x = 1\n")
    (tmp_path / "d").mkdir()
    prompt = "see @ok.py and @nope.py and @d."
    res = expand_surgical_attachments(prompt, tmp_path)
    miss = dict(unattached_refs(prompt, tmp_path, res.attached))
    assert "ok.py" not in miss
    assert miss["nope.py"] == "not found"
    assert miss["d"] == "is a folder, not a file"


def test_binary_file_is_reported(tmp_path: Path):
    (tmp_path / "b.bin").write_bytes(b"\x00\x01\x02")
    prompt = "look at @b.bin"
    res = expand_surgical_attachments(prompt, tmp_path)
    assert dict(unattached_refs(prompt, tmp_path, res.attached))["b.bin"].startswith("not loaded")
