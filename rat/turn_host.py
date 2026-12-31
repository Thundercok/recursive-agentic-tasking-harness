"""A chat turn in its own process, so it outlives the shell that started it (`/reload`, a crash, a closed window).

`rat.turn_spec.start_host` starts it. The host writes its pid file, runs `rat.runtime.run_turn`, writes every event as
one JSON line to `spec.events_path` (`rat.turn_events`), reads steer messages from the lines appended to
`spec.steer_path`, and removes its pid file when the turn has ended. SIGTERM cancels the turn the way ^C does: the host
still writes TurnFinished.
"""
from __future__ import annotations

import queue
import signal
import sys
import threading
import time
from pathlib import Path

from rat.turn_spec import TurnSpec, _tail_steer, write_pid_file


def main(argv: list[str]) -> int:
    t0 = time.monotonic()
    spec = TurnSpec.load(Path(argv[0]))
    pid_path = Path(spec.pid_path) if spec.pid_path else None
    if pid_path is not None and not pid_path.exists():  # start_host wrote it already
        write_pid_file(pid_path)
    cancel = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: cancel.set())
    signal.signal(signal.SIGHUP, signal.SIG_IGN)  # its own session already; a hangup is not a cancel
    from rat import jobs, lifeline
    from rat.config import load_config
    from rat.engine import WakeupEngine
    from rat.runtime import run_turn
    from rat.session import SessionManager, session_key
    from rat.turn_events import EventWriter
    from rat.turn_log import set_turn_start

    set_turn_start(t0)

    if spec.owner_pid:
        jobs.OWNER_PID = spec.owner_pid
    engine = WakeupEngine(load_config())
    sessions = SessionManager(engine.store)
    steer: queue.Queue[str] = queue.Queue()
    done = threading.Event()
    if spec.steer_path:
        threading.Thread(target=_tail_steer, args=(Path(spec.steer_path), steer, done), daemon=True).start()
    writer = EventWriter(Path(spec.events_path))
    try:
        lifeline.run_owned(session_key(Path(spec.project_dir), spec.chat_id), run_turn)(
            spec, writer.emit, cancel, steer, engine=engine, sessions=sessions)
    finally:
        done.set()
        writer.close()
        # Last, after TurnFinished is written: a reader that finds no pid file and no TurnFinished takes the host for
        # dead and reports the turn as failed (runtime._tail's HOST_GONE). So for a moment after TurnFinished the pid
        # file is still there; readers go by TurnFinished, and the one that settles the turn removes it too.
        if pid_path is not None:
            try:
                pid_path.unlink()
            except OSError:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
