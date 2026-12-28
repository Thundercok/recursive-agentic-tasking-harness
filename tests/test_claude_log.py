"""RAT reads Claude Code's own transcripts to learn which short messages only ever mean `git push`."""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

from rat import claude_log


def _user(text: str, origin: str = "human", **extra) -> dict:
    return {"type": "user", "turnOrigin": origin, "message": {"role": "user", "content": text}, **extra}


def _ran(*commands: str, tool: str = "Bash") -> dict:
    return {"type": "assistant", "message": {"content": [
        {"type": "tool_use", "name": tool, "input": {"command": c}} for c in commands]}}


def _write(root: Path, name: str, rows: list[dict]) -> Path:
    fp = root / "projects" / "-some-project" / f"{name}.jsonl"
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows), encoding="utf-8")
    return fp


PUSH = _ran("git push origin main 2>&1 | tail -2")


def test_a_message_that_always_ended_in_a_push_is_learned(tmp_path: Path) -> None:
    _write(tmp_path, "a", [_user("Push đi"), PUSH] * 3 + [_user("ok"), _ran("ls")] * 6)
    _write(tmp_path, "b", [_user("push  đi!"), PUSH] * 2 + [_user("push it further"), _ran("ls", "cat x")] * 6)
    claude_log.refresh(tmp_path / "state", tmp_path)
    assert claude_log.means_push("push đi", tmp_path / "state")
    assert claude_log.means_push("Push", tmp_path / "state")
    assert not claude_log.means_push("ok", tmp_path / "state")
    assert not claude_log.means_push("push it further", tmp_path / "state")
    assert not claude_log.means_push("never typed", tmp_path / "state")


def test_a_push_that_came_with_other_changes_is_not_learned(tmp_path: Path) -> None:
    more = [_ran("git commit -am x && git push"), _ran("git merge dev; git push"), _ran("git push --force"),
            _ran("git tag v1 && git push --tags")]
    _write(tmp_path, "a", [row for m in more for row in (_user("ship"), m)] * 2)
    _write(tmp_path, "b", [row for _ in range(6) for row in (_user("send"), _ran("x.py", tool="Edit"), PUSH)])
    claude_log.refresh(tmp_path / "state", tmp_path)
    assert not claude_log.means_push("ship", tmp_path / "state")
    assert not claude_log.means_push("send", tmp_path / "state")


def test_only_what_a_person_typed_counts(tmp_path: Path) -> None:
    rows = [_user("push", origin="sdk"), PUSH, _user("push", isSidechain=True), PUSH, _user("push", isMeta=True), PUSH]
    _write(tmp_path, "a", rows * 3)
    claude_log.refresh(tmp_path / "state", tmp_path)
    assert not claude_log.means_push("push", tmp_path / "state")


def test_the_saved_file_holds_no_text_and_unchanged_logs_are_not_read_again(tmp_path: Path, monkeypatch) -> None:
    state = tmp_path / "state"
    _write(tmp_path, "a", [_user("push the secret plan"), PUSH] * 5)
    b = _write(tmp_path, "b", [_user("hi"), _ran("ls")])
    claude_log.refresh(state, tmp_path)
    assert "secret" not in (state / claude_log.FILE).read_text()

    read: list[Path] = []
    real = claude_log._count
    monkeypatch.setattr(claude_log, "_count", lambda p: read.append(p) or real(p))
    b.write_text(b.read_text() + "\n")
    claude_log.refresh(state, tmp_path)
    assert read == [b] and claude_log.means_push("push the secret plan", state)


def test_a_damaged_log_or_habits_file_is_no_problem(tmp_path: Path) -> None:
    state = tmp_path / "state"
    fp = _write(tmp_path, "a", [_user("push"), PUSH] * 5)
    fp.write_text('{"type":"user", broken\n[1]\n' + fp.read_text() + '{"type":"assistant","message":null}\n')
    claude_log.refresh(state, tmp_path)
    assert claude_log.means_push("push", state)
    for bad in ("nope", '{"a": 1}', '{"a": [1, 2, {"b": 3}]}'):
        (state / claude_log.FILE).write_text(bad)
        assert not claude_log.means_push("push", state)


def _repo(tmp_path: Path) -> Path:
    def git(*args: str, cwd: Path) -> None:
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True, capture_output=True)

    git("init", "-q", "--bare", "-b", "main", str(tmp_path / "remote.git"), cwd=tmp_path)
    git("clone", "-q", str(tmp_path / "remote.git"), "work", cwd=tmp_path)
    work = tmp_path / "work"
    git("checkout", "-q", "-B", "main", cwd=work)
    (work / "a.txt").write_text("1")
    git("add", "a.txt", cwd=work)
    git("commit", "-qm", "one", cwd=work)
    git("push", "-q", "-u", "origin", "main", cwd=work)
    (work / "a.txt").write_text("2")
    git("commit", "-qam", "two", cwd=work)
    return work


def test_the_local_push_is_offered_only_when_a_plain_push_is_enough(tmp_path: Path) -> None:
    state, work = tmp_path / "state", _repo(tmp_path)
    _write(tmp_path, "a", [_user("push"), PUSH, _user("push main"), PUSH] * 5)
    claude_log.refresh(state, tmp_path)

    command, why = claude_log.learned_push("Push", work, state)
    assert command == "!git push" and "1 commit to origin/main" in why
    assert claude_log.learned_push("push main", work, state)
    assert claude_log.learned_push("commit", work, state) is None

    (work / "new.txt").write_text("x")  # not committed: the agent has to look
    assert claude_log.learned_push("push", work, state) is None
    (work / "new.txt").unlink()

    subprocess.run(["git", "checkout", "-q", "-b", "side", "--track", "origin/main"], cwd=work, check=True)
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"],
                   cwd=work, check=True)
    assert claude_log.learned_push("push main", work, state) is None  # from another branch it means a merge

    subprocess.run(["git", "checkout", "-q", "main"], cwd=work, check=True)
    subprocess.run(["git", "push", "-q"], cwd=work, check=True)
    assert claude_log.learned_push("push", work, state) is None  # nothing left to push
    assert claude_log.learned_push("push", tmp_path, state) is None  # not a repository


def test_the_logs_are_read_in_the_background_once_a_day(tmp_path: Path, monkeypatch) -> None:
    started: list[list[str]] = []
    monkeypatch.setattr(claude_log.subprocess, "Popen", lambda args, **kw: started.append(args))
    state = tmp_path / "state"
    claude_log.refresh_in_background(state, tmp_path)
    assert not started  # no Claude Code here
    _write(tmp_path, "a", [_user("push"), PUSH])
    claude_log.refresh_in_background(state, tmp_path)
    claude_log.refresh_in_background(state, tmp_path)
    assert len(started) == 1
    old = (state / claude_log.FILE).stat().st_mtime - 2 * 86400
    os.utime(state / claude_log.FILE, (old, old))
    claude_log.refresh_in_background(state, tmp_path)
    assert len(started) == 2
