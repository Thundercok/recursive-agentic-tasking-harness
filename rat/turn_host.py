"""A chat turn in its own process, so it outlives the shell that started it (`/reload`, a crash, a closed window).

`start_host(spec)` starts ``python -m rat.turn_host <spec.json>`` detached, in its own session, as `rat.jobs` starts a
job. The host writes its pid file, runs `rat.runtime.run_turn`, writes every event as one JSON line to
`spec.events_path` (`rat.turn_events`), reads steer messages from the lines appended to `spec.steer_path`, and removes
its pid file when the turn has ended. SIGTERM cancels the turn the way ^C does: the host still writes TurnFinished.

Imports here are stdlib only at the top: the shell imports this module, the host imports rat.runtime itself.
"""
from __future__ import annotations

import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

STEER_POLL_S = 0.2


@dataclass
class TurnSpec:
    project_dir: str
    chat_id: str
    prompt: str
    expanded_prompt: str = ""  # the prompt with @file attachments expanded; "" means the same as prompt
    config: dict = field(default_factory=dict)  # SessionConfig fields
    use_worktree: bool = False
    split: list[str] | None = None  # (planner, editor) for /split
    bypass_diet: bool = False
    bypass_budget: bool = False
    from_queue: bool = False
    events_path: str = ""
    steer_path: str = ""
    pid_path: str = ""
    owner_pid: int = 0  # the shell that started the turn: jobs the turn starts report back to it

    def save(self, path: Path) -> None:
        from rat.jsonio import atomic_write_json

        atomic_write_json(path, asdict(self))

    @classmethod
    def load(cls, path: Path) -> "TurnSpec":
        data = json.loads(path.read_text(encoding="utf-8"))
        known = set(cls.__dataclass_fields__)
        return cls(**{k: v for k, v in data.items() if k in known})


def spec_path_for(spec: TurnSpec) -> Path:
    return Path(spec.events_path).with_suffix(".spec.json")


def start_host(spec: TurnSpec) -> int:
    """Start the turn's host process and return its pid. Its stderr goes to `<events>.err` for a post-mortem."""
    events = Path(spec.events_path)
    events.parent.mkdir(parents=True, exist_ok=True)
    sp = spec_path_for(spec)
    spec.save(sp)
    repo_root = str(Path(__file__).resolve().parent.parent)
    env = dict(os.environ)
    pp = env.get("PYTHONPATH", "")
    if repo_root not in pp.split(os.pathsep):
        env["PYTHONPATH"] = f"{repo_root}{os.pathsep}{pp}" if pp else repo_root
    with open(events.with_suffix(".err"), "ab") as err:
        proc = subprocess.Popen(
            [sys.executable, "-m", "rat.turn_host", str(sp)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=err,
            env=env, close_fds=True, start_new_session=True, cwd=spec.project_dir,
        )
    if spec.pid_path:  # from the start, so a restart right now still finds the turn
        write_pid_file(Path(spec.pid_path), proc.pid)
    # Reap it when it ends, or it stays a zombie whose pid still answers kill(pid, 0) until the shell exits.
    threading.Thread(target=proc.wait, name=f"rat-host-{proc.pid}", daemon=True).start()
    return proc.pid


def write_pid_file(path: Path, pid: int | None = None) -> None:
    from rat.jsonio import atomic_write_json
    from rat.lifeline import start_token

    pid = pid or os.getpid()
    atomic_write_json(path, {"pid": pid, "token": start_token(pid), "started": time.time()})


def _tail_steer(path: Path, steer: queue.Queue[str], done: threading.Event) -> None:
    """Each whole line appended to `path` is one steer message (JSON-encoded, so it may hold newlines)."""
    offset = 0
    while not done.wait(STEER_POLL_S):
        try:
            with path.open("rb") as fh:
                fh.seek(offset)
                data = fh.read()
        except OSError:
            continue
        end = data.rfind(b"\n")
        if end < 0:
            continue
        offset += end + 1
        for line in data[: end + 1].decode("utf-8", errors="replace").splitlines():
            if line.strip():
                try:
                    steer.put(str(json.loads(line)))
                except ValueError:
                    steer.put(line)


def send_steer(path: Path, text: str) -> None:
    """Append one steer message for a host to pick up."""
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(text, ensure_ascii=False) + "\n")


def main(argv: list[str]) -> int:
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
        if pid_path is not None:
            try:
                pid_path.unlink()
            except OSError:
                pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
