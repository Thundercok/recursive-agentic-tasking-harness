"""Steps show in one place: printed in the scrollback, or as the dock's tree, never both."""
from __future__ import annotations

import time
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ActiveRunSnapshot, StepRecord
from rat.ui import dock
from rat.ui.theme import _ANSI_VIS_RE


class _Runtime:
    def __init__(self) -> None:
        steps = (StepRecord(1, "read", "rat/a.py", "rat/a.py", "done", 1.0),
                 StepRecord(2, "read", "rat/b.py", "rat/b.py", "running", 2.0))
        self.snap = ActiveRunSnapshot("k", "agy-gemini", "build", time.monotonic(), 0, False, 2, "thinking…", steps=steps)

    def get_snapshot(self, _skey):
        return self.snap

    def working_count(self) -> int:
        return 1

    def running_job_count(self) -> int:
        return 1


def _toolbar(tmp_path: Path) -> str:
    dock._invalidate_toolbar_cache()
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    return dock._format_toolbar(eng, "agy-gemini", "default", project_dir=tmp_path, runtime=_Runtime())


@pytest.mark.parametrize("live, tree_shown", [("1", False), ("0", True)])
def test_step_tree_only_when_steps_not_inline(tmp_path, monkeypatch, live, tree_shown) -> None:
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", live)
    monkeypatch.setattr(dock, "_STEPS_EXPANDED", True)
    out = _toolbar(tmp_path)
    assert ("├─" in out) is tree_shown
    assert ("/steps" in out) is tree_shown
    assert ("^C stop" in out) is tree_shown  # inline: the running line sits above the prompt instead


def _cols(monkeypatch, n: int) -> None:
    import os
    monkeypatch.setattr(dock.shutil, "get_terminal_size", lambda *_a, **_k: os.terminal_size((n, 40)))


def test_inline_mode_moves_the_running_line_out_of_the_dock(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", "1")
    out = _toolbar(tmp_path)
    assert "^C stop" not in out and "Read" not in out
    line = dock.running_line(_Runtime(), "k", 100)
    assert "^C stop" in line and "rat/b.py" in line and "\n" not in line


def test_running_line_is_empty_when_idle() -> None:
    class Idle:
        def get_snapshot(self, _k):
            return None
    assert dock.running_line(Idle(), "k", 100) == ""


def test_status_bar_is_one_line_with_the_running_work_in_it(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", "1")
    _cols(monkeypatch, 140)
    lines = _toolbar(tmp_path).split("\n")
    assert len(lines) == 1  # no rule and no extra rows: jobs and working chats are parts of the one line
    assert "1 job" in lines[0] and "1 working" in lines[0]


def test_dock_is_one_line_without_a_rule(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", "1")
    _cols(monkeypatch, 140)
    rows = _toolbar(tmp_path).split("\n")
    assert len(rows) == 1 and "─" not in rows[0]
    assert "context" not in rows[0]  # the project name is in the header and the title, not repeated here


def test_dock_rows_never_reach_the_edge_on_a_narrow_terminal(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("WAKEUP_LIVE_STEPS", "1")
    _cols(monkeypatch, 60)
    rows = _toolbar(tmp_path).split("\n")
    assert len(rows) == 1  # the running job is a part of the one line, which drops parts to fit
    assert all(dock._vis_len(r) < 60 for r in rows)


def test_route_row_names_the_lane_model_mode_and_effort() -> None:
    row = _ANSI_VIS_RE.sub("", dock._dock_route_row("agy-claude", "claude-sonnet-5-5", "build", "high", "", pinned=True))
    assert row == "agy-claude · claude-sonnet-5-5 · build · high"


def test_auto_route_says_why_it_was_chosen() -> None:
    row = _ANSI_VIS_RE.sub("", dock._dock_route_row("ollama", None, "build", "medium", "short local question", pinned=False))
    assert "(short local question)" in row


def test_last_run_comes_from_the_run_log_tail(tmp_path) -> None:
    import json
    from types import SimpleNamespace

    log = tmp_path / "runlog.jsonl"
    log.write_text(json.dumps({"agent": "claude", "verdict": "verified", "seconds": 12.4, "tokens": 4200}) + "\n")
    txt = _ANSI_VIS_RE.sub("", dock._dock_last_run(SimpleNamespace(runlog_file=log)))
    assert txt == "✓ claude · 12s · 4k tok"


def test_why_reasons_go_on_the_notices_line() -> None:
    from types import SimpleNamespace
    h = SimpleNamespace(token_cap=180_000, turns=5, tokens_exact=True, last_tokens=3000, level="rot", syndrome="rot",
                        score=39, recommended_cmd="/doctor", est_turns_left=None, reason="6 unverified turns")
    notice = _ANSI_VIS_RE.sub("", dock._dock_notices(h))
    assert "6 unverified turns" in notice and "/doctor" in notice
    assert "unverified" not in _ANSI_VIS_RE.sub("", dock._dock_context_row(h))


def test_healthy_chat_has_no_notices_line() -> None:
    from types import SimpleNamespace
    h = SimpleNamespace(token_cap=180_000, turns=5, tokens_exact=True, last_tokens=3000, level="ok", syndrome="healthy",
                        score=95, recommended_cmd="", est_turns_left=None, reason="")
    assert dock._dock_notices(h) == ""


def test_short_paths_drops_the_project_and_home_prefix(tmp_path, monkeypatch) -> None:
    from rat.ui.text import short_paths
    monkeypatch.setenv("HOME", str(tmp_path))
    proj = tmp_path / "Documents" / "Github"
    assert short_paths(f"mkdir -p {proj}/messenger-bridge", proj) == "mkdir -p messenger-bridge"
    assert short_paths(f"cat {tmp_path}/notes.txt", proj) == "cat ~/notes.txt"


def test_turbo_shows_on_the_top_row_only_when_on() -> None:
    assert "turbo" in _ANSI_VIS_RE.sub("", dock._dock_sessions_row(True))
    assert dock._dock_sessions_row() == ""


def test_dock_row_shows_only_running_jobs_and_processes() -> None:
    plain = lambda t: _ANSI_VIS_RE.sub("", t)  # noqa: E731
    row = plain(dock._dock_sessions_row(False, 2, 4))
    assert "2 jobs running" in row and row.rstrip().endswith("4 proc  (/ps)") and "⏳" not in row
    assert "1 job running" in plain(dock._dock_sessions_row(False, 1, 0))
    assert dock._dock_sessions_row(False, 0, 0) == ""  # idle: nothing


def test_process_count_is_read_from_ps_off_thread_and_at_most_once_per_window(monkeypatch) -> None:
    import threading
    import time

    import rat.procs as procs

    for t in threading.enumerate():  # a `ps` thread left by an earlier test would overwrite the cache mid-test
        if t.name == "rat-ps":
            t.join(5)
    calls: list[int] = []
    done, release = threading.Event(), threading.Event()

    def fake(*a, **k):
        calls.append(1)
        done.set()
        release.wait(2)  # a slow `ps`: the repaint must not wait for it
        return [procs.Proc(10, 1, "00:01", "claude -p fix"), procs.Proc(11, 10, "00:01", "npx mcp")]

    monkeypatch.setattr(procs, "descendants", fake)
    monkeypatch.setitem(dock._PROC_CACHE, "ts", -1e9)
    monkeypatch.setitem(dock._PROC_CACHE, "n", 0)
    monkeypatch.setitem(dock._PROC_CACHE, "busy", False)
    assert dock._cached_proc_count() == 0  # the repaint did not wait: it shows the last count
    assert done.wait(2)
    assert dock._cached_proc_count() == 0 and len(calls) == 1  # still reading: no second `ps`
    release.set()
    for _ in range(100):
        if not dock._PROC_CACHE["busy"]:
            break
        time.sleep(0.01)
    assert dock._cached_proc_count() == 2
    assert len(calls) == 1
