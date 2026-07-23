"""/tree's before/after snapshot sees edits to any file name, from the repo root or a subfolder."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat.recursive import _diff_snapshots, _git_snapshot


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    (repo / "sub").mkdir(parents=True)
    for cmd in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]):
        subprocess.run(["git", *cmd], cwd=repo, check=True)
    for name in ("plain.py", "my file.py", "tiếng_việt.py", "sub/x.py"):
        (repo / name).write_text("a\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=repo, check=True)
    for name in ("plain.py", "my file.py", "tiếng_việt.py", "sub/x.py"):  # dirty before the leaf runs
        (repo / name).write_text("b\n", encoding="utf-8")
    return repo


def test_snapshot_keeps_spaces_and_non_ascii_names(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    before = _git_snapshot(repo)
    for name in ("plain.py", "my file.py", "tiếng_việt.py"):
        (repo / name).write_text("c\n", encoding="utf-8")
    assert _diff_snapshots(before, _git_snapshot(repo)) == ["my file.py", "plain.py", "tiếng_việt.py"]


def test_snapshot_from_a_subfolder_reads_files_from_the_repo_root(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    before = _git_snapshot(repo / "sub")
    assert before["sub/x.py"] != "deleted"
    (repo / "sub" / "x.py").write_text("c\n", encoding="utf-8")
    assert _diff_snapshots(before, _git_snapshot(repo / "sub")) == ["sub/x.py"]
