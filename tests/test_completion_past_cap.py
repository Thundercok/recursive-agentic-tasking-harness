"""@-completion finds files past the first 200 in the project."""
from __future__ import annotations

import subprocess

from prompt_toolkit.document import Document

from rat.commands.helpers import _build_completer


def test_file_past_the_200th_completes(tmp_path, monkeypatch):
    for i in range(300):
        (tmp_path / f"a{i:03d}.txt").write_text("x")
    (tmp_path / "zz_target.py").write_text("x")
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    monkeypatch.chdir(tmp_path)
    comp = _build_completer()
    hits = [c.text for c in comp.get_completions(Document("@zz_tar"), None) if c.display_meta_text == "file"]
    assert hits == ["@zz_target.py"]
    every = [c.text for c in comp.get_completions(Document("@a"), None) if c.display_meta_text == "file"]
    assert len(every) == 200
