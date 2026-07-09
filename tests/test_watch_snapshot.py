"""/watch sees edits to source files in a repo full of ignored files, and ignores the ignored ones."""
from __future__ import annotations

import subprocess

from rat import watcher


def test_snapshot_follows_git_and_skips_ignored(tmp_path, monkeypatch):
    monkeypatch.setattr(watcher, "_lists", {})
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    (tmp_path / ".gitignore").write_text("*.gen\n", encoding="utf-8")
    for i in range(6000):
        (tmp_path / f"out{i:05d}.gen").write_text("", encoding="utf-8")
    (tmp_path / "app.py").write_text("x = 1\n", encoding="utf-8")
    snap = watcher.snapshot_mtimes(tmp_path)
    names = {p.rsplit("/", 1)[-1] for p in snap}
    assert "app.py" in names
    assert not any(n.endswith(".gen") for n in names)


def test_new_file_shows_up_after_the_list_refreshes(tmp_path, monkeypatch):
    monkeypatch.setattr(watcher, "_lists", {})
    monkeypatch.setattr(watcher, "_LIST_TTL_S", 0.0, raising=False)
    (tmp_path / "a.py").write_text("", encoding="utf-8")
    before = watcher.snapshot_mtimes(tmp_path)
    (tmp_path / "b.py").write_text("", encoding="utf-8")
    assert watcher.snapshot_mtimes(tmp_path) != before
