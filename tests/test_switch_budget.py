"""Switching budgets from the control-room design: 60 chats in 16 projects, measured on this machine.

- the ^O chat list's rows are ready (chat_items, which ^O draws inline; no process starts): p95 under 150 ms
- a switch redraws the other chat: p95 under 100 ms
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import pytest

from rat.config import WakeupConfig
from rat.engine import WakeupEngine
from rat.runtime import ExecutionManager
from rat.session import SessionManager
from rat.store import SessionTurn
from rat.ui import ShellEventView

PROJECTS, CHATS, TURNS, RUNS = 16, 60, 3, 20
REPLY = "\n".join(f"- step {i}: changed `rat/x{i}.py` and ran the tests, 12 passed" for i in range(40))


def _p95(samples: list[float]) -> float:
    s = sorted(samples)
    return s[max(0, int(round(0.95 * len(s))) - 1)]


@pytest.fixture
def big_store(tmp_path: Path):
    eng = WakeupEngine(WakeupConfig(state_dir=tmp_path / "state"))
    sm = SessionManager(eng.store, eng.store.load_state())
    rt = ExecutionManager(eng, sm)
    chats: list[tuple[Path, str]] = []
    projs = []
    for p in range(PROJECTS):
        d = (tmp_path / f"proj{p:02d}").resolve()
        d.mkdir()
        projs.append(d)
    for c in range(CHATS):
        proj = projs[c % PROJECTS]
        cid = f"c-{c:03d}"
        for t in range(TURNS):
            eng.store.append_turn(proj, SessionTurn.make("claude", f"task {c} part {t}", REPLY, "verified"), chat_id=cid)
        eng.store.record_project_visit(proj, sm.state)
        chats.append((proj, cid))
    return eng, sm, rt, chats


def test_fixture_has_the_design_size(big_store):
    _eng, sm, rt, chats = big_store
    found = sm.list_all_sessions(chats[0][0], rt.active_statuses())
    assert len(found) == CHATS
    assert len({s.project_dir for s in found}) == PROJECTS


def test_chat_list_is_ready_fast(big_store):
    from types import SimpleNamespace

    from rat.commands.pickers import chat_items

    eng, sm, rt, chats = big_store
    ctx = SimpleNamespace(engine=eng, sessions=sm, runtime=rt, cwd=chats[0][0], chat_id=chats[0][1])
    chat_items(ctx)  # warm imports and caches; the budget is for a ready list, not the first call
    samples = []
    for _ in range(RUNS):
        t0 = time.perf_counter()
        rows = chat_items(ctx)
        samples.append(time.perf_counter() - t0)
    assert len(rows) > CHATS
    p95 = _p95(samples)
    print(f"\n^O list data p95 {p95 * 1000:.1f} ms (budget 150)")
    assert p95 < 0.150


def test_switch_redraw_is_fast(big_store, monkeypatch):
    eng, sm, rt, chats = big_store
    monkeypatch.setattr(sys.stdout, "isatty", lambda: True, raising=False)
    view = ShellEventView(eng, sm, rt)
    out: list[str] = []
    view.enter_session(chats[0][0], chats[0][1], out.append)
    samples = []
    for i in range(1, RUNS + 1):
        proj, cid = chats[i * 7 % CHATS]
        t0 = time.perf_counter()
        view.enter_session(proj, cid, out.append)
        samples.append(time.perf_counter() - t0)
    p95 = _p95(samples)
    print(f"\nswitch redraw p95 {p95 * 1000:.1f} ms (budget 100)")
    assert p95 < 0.100
