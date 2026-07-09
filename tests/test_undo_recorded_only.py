"""Web undo reverses only diffs that a recorded RAT run produced, and the whole diff even when the client's copy was cut."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from rat.worktree import find_recorded_diff, undo_patch


def _repo(tmp: Path) -> Path:
    r = tmp / "repo"
    r.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=r, check=True)
    subprocess.run(["git", "-c", "user.email=a@b", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"], cwd=r, check=True)
    return r


def _record(raw: Path, task_id: str, diff: str) -> None:
    raw.mkdir(parents=True, exist_ok=True)
    (raw / f"{task_id}.json").write_text(json.dumps({"task_id": task_id, "diff": diff}), encoding="utf-8")


def _new_file_diff(name: str, lines: int) -> str:
    body = "".join(f"+line {i}\n" for i in range(lines))
    return (f"diff --git a/{name} b/{name}\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n"
            f"+++ b/{name}\n@@ -0,0 +1,{lines} @@\n{body}")


def test_unrecorded_patch_is_refused(tmp_path):
    raw = tmp_path / "raw"
    _record(raw, "rat-claude-aaaaaa", _new_file_diff("a.txt", 2))
    assert find_recorded_diff(raw, _new_file_diff("evil.txt", 2)) is None
    assert find_recorded_diff(raw, "") is None
    assert find_recorded_diff(raw, _new_file_diff("a.txt", 2), task_id="../etc/passwd") is None


def test_cut_copy_resolves_to_the_whole_diff_and_undoes(tmp_path):
    repo = _repo(tmp_path)
    full = _new_file_diff("big.txt", 3000)  # well past the 16000-char cap clients see
    assert len(full) > 16000
    (repo / "big.txt").write_text("".join(f"line {i}\n" for i in range(3000)), encoding="utf-8")
    raw = tmp_path / "raw"
    _record(raw, "rat-agy-bbbbbb", full)
    cut = full[:16000]
    assert undo_patch(repo, cut, apply=False)[0] is False  # the cut copy alone can't be reversed
    found = find_recorded_diff(raw, cut)
    assert found == full
    ok, msg = undo_patch(repo, found, apply=True)
    assert ok, msg
    assert not (repo / "big.txt").exists()


def test_task_id_limits_the_lookup(tmp_path):
    raw = tmp_path / "raw"
    d = _new_file_diff("a.txt", 2)
    _record(raw, "rat-one", d)
    _record(raw, "rat-two", _new_file_diff("b.txt", 2))
    assert find_recorded_diff(raw, d, task_id="rat-one") == d
    assert find_recorded_diff(raw, d, task_id="rat-two") is None
