"""What a shell needs to run a chat turn in its own process: the spec, starting the host, steering it.

`start_host(spec)` starts ``python -m rat.turn_host <spec.json>`` detached, in its own session, as `rat.jobs` starts a
job. The host itself is `rat.turn_host`; it imports the runtime, this module does not.
"""
from __future__ import annotations

import json
import os
import queue
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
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


def host_of(pid_path: str) -> tuple[int, float]:
    """(pid, seconds since it started) of a turn's host process; pid 0 when it is not running any more."""
    from rat.lifeline import start_token

    try:
        info = json.loads(Path(pid_path).read_text(encoding="utf-8"))
        pid, token = int(info.get("pid") or 0), str(info.get("token") or "")
        age = max(0.0, time.time() - float(info.get("started") or time.time()))
    except (OSError, ValueError, TypeError, AttributeError):
        return 0, 0.0
    return (pid if pid and token and start_token(pid) == token else 0), age


def live_turns(turns_dir: Path, wanted=lambda spec: True) -> Iterator[TurnSpec]:
    """The turns running now that every RAT window started here and `wanted` accepts."""
    for sp in sorted(turns_dir.glob("*.spec.json")) if turns_dir.is_dir() else ():
        try:
            spec = TurnSpec.load(sp)
        except (OSError, ValueError, TypeError):
            continue  # it ended just now, or is half written
        if wanted(spec) and host_of(spec.pid_path)[0]:  # the pid is asked last: that starts `ps`
            yield spec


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
