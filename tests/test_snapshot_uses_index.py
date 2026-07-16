"""Turn snapshots start from a copy of the repo's own index (its stat cache), so a big repo isn't rehashed 3x a turn.

The tree they produce is the same: tracked edits, staged edits, deletions and untracked files, and the user's own
index is never touched."""
from __future__ import annotations

import subprocess
from pathlib import Path

from rat import worktree
from rat.worktree import diff_between, snapshot_tree


def _git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


def _repo(tmp_path: Path) -> Path:
    r = tmp_path / "r"
    r.mkdir()
    _git(r, "init", "-q")
    for name in ("a.txt", "b.txt", "c.txt"):
        (r / name).write_text(f"{name}\n")
    _git(r, "add", "-A")
    _git(r, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init")
    return r


def test_snapshot_does_not_rebuild_the_index_from_head(tmp_path: Path, monkeypatch):
    r = _repo(tmp_path)
    calls: list[tuple[str, ...]] = []
    real = worktree._run_git

    def spy(cwd, *args, **kw):
        calls.append(args)
        return real(cwd, *args, **kw)

    monkeypatch.setattr(worktree, "_run_git", spy)
    assert snapshot_tree(r)
    assert not any(a[:1] == ("read-tree",) for a in calls)


def test_snapshot_tree_matches_the_working_tree(tmp_path: Path):
    r = _repo(tmp_path)
    before = snapshot_tree(r)
    index_before = (r / ".git" / "index").read_bytes()
    (r / "a.txt").write_text("changed\n")          # unstaged edit
    (r / "b.txt").write_text("staged\n")
    _git(r, "add", "b.txt")                          # staged edit
    (r / "c.txt").unlink()                           # deletion
    (r / "new.txt").write_text("new\n")              # untracked
    index_mid = (r / ".git" / "index").read_bytes()
    after = snapshot_tree(r)
    assert (r / ".git" / "index").read_bytes() == index_mid != index_before
    d = diff_between(r, before, after)
    for name in ("a.txt", "b.txt", "c.txt", "new.txt"):
        assert f"b/{name}" in d
    assert "+changed" in d and "+staged" in d and "+new" in d


def test_snapshot_in_a_repo_without_commits(tmp_path: Path):
    r = tmp_path / "e"
    r.mkdir()
    _git(r, "init", "-q")
    (r / "x.txt").write_text("x\n")
    assert snapshot_tree(r)


def test_same_size_edit_right_after_commit_is_seen(tmp_path: Path):
    """Racy-git: an edit in the same second as the index write, same size, must still show in the snapshot."""
    for i in range(5):
        r = tmp_path / f"q{i}"
        r.mkdir()
        _git(r, "init", "-q")
        (r / "a.py").write_text("x=1\n")
        _git(r, "add", ".")
        _git(r, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "i")
        before = snapshot_tree(r)
        (r / "a.py").write_text("x=2\n")
        assert "+x=2" in diff_between(r, before, snapshot_tree(r))
