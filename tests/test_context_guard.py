"""The PreToolUse guard that keeps whole big files out of Claude's context."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from rat import context_guard
from rat.adapters.claude_code import _guard_settings_args
from rat.context_guard import MAX_LOCK_OR_LOG_BYTES, MAX_READ_BYTES, check_tool_call

SCRIPT = Path(context_guard.__file__)


def _file(folder: Path, name: str, size: int) -> Path:
    p = folder / name
    p.write_bytes(b"x" * size)
    return p


def _read(cwd: Path, name: str, **extra) -> str | None:
    return check_tool_call({"tool_name": "Read", "cwd": str(cwd), "tool_input": {"file_path": name, **extra}})


def _bash(cwd: Path, command: str) -> str | None:
    return check_tool_call({"tool_name": "Bash", "cwd": str(cwd), "tool_input": {"command": command}})


def test_a_big_read_without_a_window_is_blocked(tmp_path: Path) -> None:
    p = _file(tmp_path, "big.py", MAX_READ_BYTES + 1)
    assert "offset and limit" in _read(tmp_path, "big.py")
    assert "big.py is 64 KB" in _read(tmp_path, str(p))
    assert _read(tmp_path, "big.py", limit=100) is None
    assert _read(tmp_path, "big.py", offset=0) is None  # set, even to 0


def test_files_up_to_the_cap_pass(tmp_path: Path) -> None:
    _file(tmp_path, "ok.py", MAX_READ_BYTES)
    assert _read(tmp_path, "ok.py") is None
    assert _read(tmp_path, "missing.py") is None
    assert _read(tmp_path, ".") is None
    assert _read(tmp_path, "") is None


@pytest.mark.parametrize("name", ["run.jsonl", "uv.lock", "Cargo.lock", "package-lock.json"])
def test_lockfiles_and_jsonl_have_a_lower_cap(tmp_path: Path, name: str) -> None:
    _file(tmp_path, name, MAX_LOCK_OR_LOG_BYTES + 1)
    assert name in _read(tmp_path, name)
    assert name in _bash(tmp_path, f"cat {name}")


@pytest.mark.parametrize("name", ["shot.png", "photo.JPG", "paper.pdf"])
def test_images_and_pdfs_are_never_blocked(tmp_path: Path, name: str) -> None:
    _file(tmp_path, name, 10 * MAX_READ_BYTES)
    assert _read(tmp_path, name) is None


def test_a_whole_file_cat_is_blocked(tmp_path: Path) -> None:
    _file(tmp_path, "big.txt", MAX_READ_BYTES + 1)
    (tmp_path / "sub").mkdir()
    _file(tmp_path / "sub", "deep.txt", MAX_READ_BYTES + 1)
    for cmd in ("cat big.txt", "  cat   'big.txt' ", f"cat {tmp_path / 'big.txt'}", "cd sub && cat deep.txt",
                f"cd {tmp_path / 'sub'} && cat deep.txt"):
        assert "instead of cat" in (_bash(tmp_path, cmd) or ""), cmd


@pytest.mark.parametrize("cmd", [
    "cat big.txt | head -n 20", "cat big.txt > copy.txt", "cat small.txt", "cat nothing.txt", "cat $FILE", "cat 'a",
    "pytest -q", "git show HEAD:big.txt", "rg foo big.txt", "grep -n x big.txt", "python big.txt", "head big.txt",
    "cat big.txt; ls", "",
])
def test_other_commands_pass(tmp_path: Path, cmd: str) -> None:
    _file(tmp_path, "big.txt", MAX_READ_BYTES + 1)
    _file(tmp_path, "small.txt", 10)
    assert _bash(tmp_path, cmd) is None


@pytest.mark.parametrize("payload", [{}, {"tool_name": "Read"}, {"tool_name": "Read", "tool_input": "x"},
                                     {"tool_name": "Bash", "tool_input": None}, {"tool_name": "Edit"}, [], None])
def test_odd_payloads_pass(payload) -> None:
    assert check_tool_call(payload) is None


def _run(stdin: str, cwd: Path) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-I", "-S", str(SCRIPT)], input=stdin, cwd=cwd, capture_output=True, text=True)


def test_exit_codes(tmp_path: Path) -> None:
    _file(tmp_path, "big.py", MAX_READ_BYTES + 1)
    call = {"tool_name": "Read", "cwd": str(tmp_path), "tool_input": {"file_path": "big.py"}}
    blocked = _run(json.dumps(call), tmp_path)
    assert (blocked.returncode, blocked.stderr.count("\n")) == (2, 1)
    call["tool_input"]["limit"] = 50
    assert _run(json.dumps(call), tmp_path).returncode == 0
    for junk in ("", "{oops", "\x00"):  # a payload it cannot read must never stop a turn
        assert _run(junk, tmp_path).returncode == 0


# ── how the Claude lane gets it ─────────────────────────────────────────────

@pytest.fixture
def state(tmp_path: Path, monkeypatch) -> Path:
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "state"))
    monkeypatch.delenv("RAT_CLAUDE_USER", raising=False)
    return tmp_path / "state"


def test_the_settings_file_runs_the_guard(state: Path, tmp_path: Path) -> None:
    flag, file = _guard_settings_args()
    assert (flag, Path(file)) == ("--settings", state / "claude_guard.json")
    [entry] = json.loads(Path(file).read_text())["hooks"]["PreToolUse"]
    assert entry["matcher"] == "Read|Bash"
    _file(tmp_path, "big.py", MAX_READ_BYTES + 1)
    (tmp_path / "json.py").write_text("raise SystemExit(9)")  # a project's own module must not shadow the stdlib
    call = {"tool_name": "Read", "cwd": str(tmp_path), "tool_input": {"file_path": "big.py"}}
    out = subprocess.run(entry["hooks"][0]["command"], shell=True, input=json.dumps(call), cwd=tmp_path,
                         capture_output=True, text=True)
    assert out.returncode == 2, out.stderr


def test_the_settings_file_is_written_once_and_repaired(state: Path) -> None:
    file = Path(_guard_settings_args()[1])
    before = file.stat().st_mtime_ns
    _guard_settings_args()
    assert file.stat().st_mtime_ns == before
    good = file.read_text()
    file.write_text("{}")
    _guard_settings_args()
    assert file.read_text() == good


def test_no_guard_with_the_users_own_settings_or_an_unwritable_folder(state: Path, monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("RAT_CLAUDE_USER", "1")
    assert _guard_settings_args() == []
    monkeypatch.delenv("RAT_CLAUDE_USER")
    (tmp_path / "file").write_text("")
    monkeypatch.setenv("RAT_STATE_DIR", str(tmp_path / "file"))
    assert _guard_settings_args() == []


def test_a_claude_run_carries_the_guard(state: Path, fake_claude, tmp_path: Path, monkeypatch) -> None:
    from rat import lifeline
    from rat.adapters.base import Budget
    from rat.adapters.claude_code import ClaudeCodeAdapter

    seen: list[list[str]] = []
    real = lifeline.popen
    monkeypatch.setattr(lifeline, "popen", lambda cmd, **kw: seen.append(cmd) or real(cmd, **kw))
    for lean in (True, False):
        ClaudeCodeAdapter(lean_mode=lean).run("hi", tmp_path, Budget(), on_delta=lambda _d: None)
    assert ["--settings" in cmd for cmd in seen] == [True, False]
