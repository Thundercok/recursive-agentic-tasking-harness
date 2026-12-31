"""Long commands that outlive a turn: `rat job run -- <cmd>`.

A headless agent cannot wait cheaply: whatever it starts in the background dies with its turn, so it sits in the turn
polling. Here the command runs under a detached supervisor instead, the agent ends its turn, and when the command
exits RAT sends the result back into the chat that started it (ExecutionManager.deliver_finished_jobs).

One JSON record and one log per job. The agent's turn learns where they go from RAT_JOB_* variables that
lifeline.popen adds inside `for_chat`. Delivery claims a record by renaming it, so it happens once.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import signal
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Iterator

from rat.jsonio import atomic_write_json

TAIL_LINES = 40
TAIL_CHARS = 4000
START_GRACE_S = 60.0
CANCEL_GRACE_S = 3.0
BOOT_DRIFT_S = 5.0
_chat: ContextVar[tuple[str, str, str] | None] = ContextVar("rat_job_chat", default=None)


@contextmanager
def for_chat(state_dir: Path, project: Path, chat_id: str) -> Iterator[None]:
    """Jobs started by processes spawned inside this block report back to this chat."""
    token = _chat.set((str(state_dir / "jobs"), str(project.resolve()), chat_id))
    try:
        yield
    finally:
        _chat.reset(token)


OWNER_PID = 0  # a turn host sets this to the shell that started it; 0 means this process


def env_vars() -> dict[str, str]:
    ctx = _chat.get()
    if ctx is None:
        return {}
    return {
        "RAT_JOBS_DIR": ctx[0],
        "RAT_JOB_PROJECT": ctx[1],
        "RAT_JOB_CHAT": ctx[2],
        "RAT_JOB_OWNER": str(OWNER_PID or os.getpid()),
    }


def prompt_hint() -> str:
    """Tells the agent how to hand off a long command; empty outside `for_chat`."""
    if _chat.get() is None:
        return ""
    run = f"{shlex.quote(sys.executable)} -m rat.jobs run -- '<command>'"
    return (
        "[LONG COMMANDS: never wait or poll for anything over 2 minutes, and do not use background tasks (they die "
        f"with your turn). Run `{run}`, then end your turn. You get a new message with the exit code and output "
        "when it finishes.]"
    )


def _jobs_dir() -> Path:
    raw = os.environ.get("RAT_JOBS_DIR")
    if raw:
        return Path(raw)
    from rat.config import load_config

    return load_config().state_dir / "jobs"


def _read(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and data.get("id") else None


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def start(command: str, cwd: Path, jobs_dir: Path) -> dict:
    jobs_dir.mkdir(parents=True, exist_ok=True)
    job_id = uuid.uuid4().hex[:8]
    record = {
        "id": job_id,
        "command": command,
        "cwd": str(cwd),
        "project": os.environ.get("RAT_JOB_PROJECT", ""),
        "chat_id": os.environ.get("RAT_JOB_CHAT", ""),
        "owner": int(os.environ.get("RAT_JOB_OWNER") or 0),
        "log": str(jobs_dir / f"{job_id}.log"),
        "started": time.time(),
        "status": "running",
        "pid": 0,
        "boot": _boot_time(),
        "exit_code": None,
        # The supervisor needs rat's folder on PYTHONPATH; the command gets the caller's own value back.
        "pythonpath": os.environ.get("PYTHONPATH"),
    }
    path = jobs_dir / f"{job_id}.json"
    atomic_write_json(path, record)
    repo_root = str(Path(__file__).resolve().parent.parent)
    sup_env = dict(os.environ)
    existing_pp = sup_env.get("PYTHONPATH", "")
    if repo_root not in existing_pp.split(os.pathsep):
        sup_env["PYTHONPATH"] = f"{repo_root}{os.pathsep}{existing_pp}" if existing_pp else repo_root
    subprocess.Popen(
        [sys.executable, "-m", "rat.jobs", "_supervise", str(path)],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env=sup_env, close_fds=True, start_new_session=True,
    )
    return record


def supervise(path: Path) -> int:
    """The detached process: run the command, then record how it ended."""
    record = _read(path)
    if record is None:
        return 2
    record["pid"] = os.getpid()
    atomic_write_json(path, record)
    env = dict(os.environ)
    if "pythonpath" in record:  # records written before this field keep the old behaviour
        if record["pythonpath"] is None:
            env.pop("PYTHONPATH", None)
        else:
            env["PYTHONPATH"] = str(record["pythonpath"])
    try:
        with open(record["log"], "wb") as log:
            code = subprocess.run(
                record["command"], shell=True, cwd=record["cwd"], stdin=subprocess.DEVNULL, stdout=log,
                stderr=subprocess.STDOUT, env=env,
            ).returncode
    except OSError as exc:
        Path(record["log"]).write_text(f"could not start: {exc}\n", encoding="utf-8")
        code = 127
    record.update(status="done", exit_code=code, finished=time.time())
    atomic_write_json(path, record)
    return 0


_BOOT: list[float | None] = []


def _boot_time() -> float | None:
    """When this machine last started, from the OS, or None where it can't be read. (Wall clock minus
    time.monotonic() would drift by every sleep of a laptop.)"""
    if _BOOT:
        return _BOOT[0]
    boot: float | None = None
    try:
        with open("/proc/stat", encoding="ascii") as fh:
            boot = next((float(ln.split()[1]) for ln in fh if ln.startswith("btime ")), None)
    except OSError:
        try:
            out = subprocess.run(["sysctl", "-n", "kern.boottime"], capture_output=True, text=True, timeout=2,
                                 check=False).stdout
            m = re.search(r"sec\s*=\s*(\d+)", out)
            boot = float(m.group(1)) if m else None
        except (OSError, subprocess.SubprocessError):
            boot = None
    _BOOT.append(boot)
    return boot


def _from_older_boot(record: dict) -> bool:
    boot, now_boot = record.get("boot"), _boot_time()
    return isinstance(boot, (int, float)) and now_boot is not None and abs(now_boot - boot) > BOOT_DRIFT_S


def _lost(record: dict) -> bool:
    """Still marked running, but nothing is running it (reboot, kill -9)."""
    if record.get("status") != "running":
        return False
    # After a reboot the old pid can belong to an unrelated process, which kept the job "running" forever.
    if _from_older_boot(record):
        return True
    pid = int(record.get("pid") or 0)
    if pid:
        return not _alive(pid)
    return time.time() - float(record.get("started") or 0) > START_GRACE_S


def running(jobs_dir: Path, chat_id: str | None = None) -> list[dict]:
    """Jobs whose command is still running (not lost, not finished), oldest first; one chat's if `chat_id` is given."""
    out = [r for r in map(_read, jobs_dir.glob("*.json")) if r and r.get("status") == "running" and not _lost(r)]
    if chat_id is not None:
        out = [r for r in out if r.get("chat_id") == chat_id]
    return sorted(out, key=lambda r: float(r.get("started") or 0))


RECENT_S = 86400.0  # finished jobs the Web Desk still lists


def state_of(record: dict) -> str:
    """'running', 'exit 0', 'killed' or 'lost': "done" alone hid whether the command failed."""
    if _lost(record):
        return "lost"
    state = str(record.get("status"))
    if state == "done":
        code = record.get("exit_code")
        return f"exit {code}" if isinstance(code, int) and code >= 0 else "killed"
    return state


def listing(jobs_dir: Path, recent_s: float = RECENT_S) -> list[dict]:
    """Running jobs (oldest first), then the ones that finished in the last `recent_s` seconds (newest first),
    delivered to their chat or not. Each record gets "state" (see `state_of`)."""
    now = time.time()
    live: list[dict] = []
    ended: list[dict] = []
    for path in [*jobs_dir.glob("*.json"), *jobs_dir.glob("*.delivered")]:
        record = _read(path)
        if record is None:
            continue
        record["state"] = state_of(record)
        if record["state"] == "running":
            live.append(record)
            continue
        when = float(record.get("finished") or 0)
        if not when:  # lost: never finished; when its record last changed
            try:
                when = path.stat().st_mtime
            except OSError:
                continue
        if now - when <= recent_s:
            record["finished"] = when
            ended.append(record)
    live.sort(key=lambda r: float(r.get("started") or 0))
    ended.sort(key=lambda r: float(r.get("finished") or 0), reverse=True)
    return live + ended


def describe_running(record: dict) -> str:
    """'job a1b2c3d4 running 2m 10s · make test' for the line above the prompt."""
    secs = int(max(0.0, time.time() - float(record.get("started") or 0)))
    mins, sec = divmod(secs, 60)
    return f"job {record['id']} running {f'{mins}m ' if mins else ''}{sec}s · {str(record.get('command'))[:60]}"


def claim_finished(jobs_dir: Path) -> list[dict]:
    """Finished jobs this process should report, each returned exactly once."""
    out: list[dict] = []
    for path in sorted(jobs_dir.glob("*.json")):
        record = _read(path)
        if record is None or not record.get("chat_id"):
            continue
        owner = int(record.get("owner") or 0)
        # a pid saved before the last reboot may now be an unrelated live process
        if owner and owner != os.getpid() and _alive(owner) and not _from_older_boot(record):
            continue                    # another open RAT window started it
        if _lost(record):
            record = _read(path) or record      # it may have finished between the read and the check
            if record.get("status") == "running":
                record["status"] = "lost"
        if record.get("status") not in ("done", "lost"):
            continue
        try:
            os.rename(path, path.with_suffix(".delivered"))
        except OSError:
            continue
        out.append(record)
    return out


def _tail(log: str) -> str:
    try:
        with open(log, "rb") as fh:
            fh.seek(max(0, os.fstat(fh.fileno()).st_size - TAIL_CHARS * 4))
            text = fh.read().decode("utf-8", errors="replace")
    except OSError:
        return ""
    return "\n".join(text.rstrip().splitlines()[-TAIL_LINES:])[-TAIL_CHARS:]


def result_message(record: dict) -> str:
    if record.get("status") == "lost":
        how = "stopped without an exit code"
    else:
        mins = (float(record.get("finished") or 0) - float(record.get("started") or 0)) / 60
        code = record.get("exit_code")
        if isinstance(code, int) and code < 0:  # subprocess reports a signal as a negative code
            try:
                sig = signal.Signals(-code).name
            except ValueError:
                sig = f"signal {-code}"
            how = f"killed by {sig} after {mins:.1f} min"
        else:
            how = f"exit {code} after {mins:.1f} min"
    # "@name" in a prompt attaches that file; log output must not do that
    body = f"$ {record.get('command')}\n{_tail(str(record.get('log'))) or '(no output)'}".replace("@", "@​")
    return f"[JOB {record['id']} finished: {how}]\nFull log: {record.get('log')}\n\n{body}\n\nContinue the task."


def cancel(job_id: str, jobs_dir: Path) -> bool:
    path = jobs_dir / f"{job_id}.json"
    record = _read(path)
    if record is None or record.get("status") != "running" or not record.get("pid"):
        return False
    if not _alive(int(record["pid"])):
        return False
    pgid = int(record["pid"])  # the supervisor starts its own session, so its pid is the job's process group
    try:
        os.killpg(pgid, signal.SIGTERM)
    except OSError:
        return False
    # A command that ignores SIGTERM would keep running with its record gone, out of reach of `rat job`.
    deadline = time.monotonic() + CANCEL_GRACE_S
    while time.monotonic() < deadline and _group_alive(pgid):
        time.sleep(0.05)
    if _group_alive(pgid):
        try:
            os.killpg(pgid, signal.SIGKILL)
        except OSError:
            pass
    path.unlink(missing_ok=True)
    return True


def _group_alive(pgid: int) -> bool:
    """Whether any process of the group still runs. Zombies (an exited supervisor its parent has not reaped yet)
    keep the group id taken but run nothing, so they do not count."""
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:
        out = subprocess.run(["ps", "-A", "-o", "pgid=,stat="], capture_output=True, text=True, timeout=5,
                             check=False).stdout
    except (OSError, subprocess.SubprocessError):
        return True
    for ln in out.splitlines():
        parts = ln.split()
        if len(parts) == 2 and parts[0] == str(pgid) and not parts[1].startswith("Z"):
            return True
    return False


USAGE = "usage: rat job run -- <command> | rat job list | rat job cancel <id>"


def main(args: list[str]) -> int:
    verb, rest = (args[0], args[1:]) if args else ("", [])
    if verb == "_supervise" and len(rest) == 1:
        return supervise(Path(rest[0]))
    if verb == "run":
        if rest[:1] == ["--"]:
            rest = rest[1:]
        if rest:
            command = rest[0] if len(rest) == 1 else shlex.join(rest)
            record = start(command, Path.cwd(), _jobs_dir())
            after = "End your turn now; the result arrives as a new message." if record["chat_id"] else "No chat to notify."
            print(f"job {record['id']} started · log: {record['log']}\n{after}")
            return 0
    if verb in ("-h", "--help", "help"):
        print(USAGE)
        return 0
    if verb == "list":
        records = [r for r in map(_read, _jobs_dir().glob("*.json")) if r]
        records.sort(key=lambda r: float(r.get("started") or 0))  # file names are random ids: oldest first
        for r in records:
            state = state_of(r)
            print(f"{r['id']}  {state:<8} {str(r.get('command'))[:70]}  · log: {r.get('log', '?')}")
        if not records:
            print("no jobs")
        return 0
    if verb == "cancel" and len(rest) == 1:
        ok = cancel(rest[0], _jobs_dir())
        print("cancelled" if ok else "no running job with that id")
        return 0 if ok else 1
    print(USAGE, file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
