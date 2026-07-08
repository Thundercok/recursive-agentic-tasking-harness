"""Recording agy usage from parallel turns (threads or processes) must not lose updates."""
from __future__ import annotations

import multiprocessing as mp
import threading
from pathlib import Path

from rat.config import WakeupConfig
from rat.engine import WakeupEngine


def _store(state: Path):
    return WakeupEngine(WakeupConfig(state_dir=state)).store


def test_parallel_threads_record_every_token(tmp_path):
    st = _store(tmp_path / "state")
    st.write_agy_limit("agy-gemini", 80, 90)

    def work() -> None:
        for _ in range(50):
            st.record_agy_usage("agy-gemini", 1000)

    ts = [threading.Thread(target=work) for _ in range(4)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert st.read_agy_limits()["agy-gemini"]["spent_tokens"] == 4 * 50 * 1000


def _proc_work(state: str) -> None:
    st = _store(Path(state))
    for _ in range(40):
        st.record_agy_usage("agy-claude", 10)


def test_parallel_processes_record_every_token(tmp_path):
    state = tmp_path / "state"
    st = _store(state)
    st.write_agy_limit("agy-claude", 80, 90)
    ctx = mp.get_context("spawn")
    ps = [ctx.Process(target=_proc_work, args=(str(state),)) for _ in range(3)]
    [p.start() for p in ps]
    [p.join(60) for p in ps]
    assert all(p.exitcode == 0 for p in ps)
    assert st.read_agy_limits()["agy-claude"]["spent_tokens"] == 3 * 40 * 10
