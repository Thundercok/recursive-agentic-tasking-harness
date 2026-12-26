"""/watch: background debounced test/lint sentinel with ledger diagnostics & dock alerts."""
from __future__ import annotations

import json
import os
import signal
import subprocess
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Callable, Literal

from rat import envfile, lifeline
from rat.project_files import SKIP_DIRS, project_files
from rat.jsonio import atomic_write_json
from rat.ledger import StateEvent

WatchState = Literal["off", "idle", "running", "passed", "failed"]

_WATCH_SKIP_DIRS = set(SKIP_DIRS) | {".rat", ".rat_worktrees", ".agent-p", ".agent_p_worktrees", ".pytest_cache", ".mypy_cache", ".ruff_cache"}


@dataclass(frozen=True)
class WatchStatus:
    project_dir: str
    cmd: str
    enabled: bool
    state: WatchState = "off"
    exit_code: int | None = None
    seconds: float = 0.0
    last_line: str = ""
    tail: str = ""
    updated_at: float = 0.0
    runs: int = 0


def _watch_config_file(store, project_dir: Path) -> Path:
    return store._project_dir(project_dir) / "watch.json"


def _watch_status_file(store, project_dir: Path) -> Path:
    return store._project_dir(project_dir) / "last_watch.json"


def load_watch_status(store, project_dir: Path) -> WatchStatus | None:
    proj = project_dir.resolve()
    sentinel = _MANAGER.get(proj)
    if sentinel is not None:
        return sentinel.status()
    fp = _watch_status_file(store, proj)
    if fp.is_file():
        try:
            d = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(d, dict) and d.get("cmd"):
                return WatchStatus(
                    project_dir=str(proj),
                    cmd=str(d.get("cmd") or ""),
                    enabled=bool(d.get("enabled", False)),
                    state=str(d.get("state") or "off"),  # type: ignore[arg-type]
                    exit_code=d.get("exit_code") if isinstance(d.get("exit_code"), int) else None,
                    seconds=float(d.get("seconds") or 0.0),
                    last_line=str(d.get("last_line") or ""),
                    tail=str(d.get("tail") or ""),
                    updated_at=float(d.get("updated_at") or 0.0),
                    runs=int(d.get("runs") or 0),
                )
        except (OSError, ValueError, TypeError):
            pass
    cfg_fp = _watch_config_file(store, proj)
    if cfg_fp.is_file():
        try:
            c = json.loads(cfg_fp.read_text(encoding="utf-8"))
            if isinstance(c, dict) and c.get("cmd"):
                return WatchStatus(str(proj), str(c["cmd"]), bool(c.get("enabled", False)), "idle" if c.get("enabled") else "off")
        except (OSError, ValueError, TypeError):
            pass
    return None


_LIST_TTL_S = 5.0
_lists: dict[str, tuple[float, list[str]]] = {}


def _watched_files(root: Path) -> list[str]:
    """The project's files as git sees them (ignored ones left out), refreshed every few seconds. The old walk
    stopped at 4000 files in folder order, so in a repo with generated or ignored files a source edit past the
    cap never started a run."""
    key = str(root)
    hit = _lists.get(key)
    now = time.monotonic()
    if hit and now - hit[0] < _LIST_TTL_S:
        return hit[1]
    files = [
        f for f in project_files(root)
        if not set(Path(f).parts[:-1]) & _WATCH_SKIP_DIRS and not f.endswith((".pyc", ".pyo", ".tmp"))
    ]
    _lists[key] = (now, files)
    return files


def snapshot_mtimes(project_dir: Path, max_files: int = 20000) -> dict[str, int]:
    out: dict[str, int] = {}
    root = project_dir.resolve()
    for rel in _watched_files(root)[:max_files]:
        fp = os.path.join(root, rel)
        try:
            out[fp] = os.stat(fp).st_mtime_ns
        except OSError:
            continue
    return out


def _run_watch_cmd(
    cmd: str, workdir: Path, timeout: float = 120.0, tail_lines: int = 24, on_start: Callable | None = None,
) -> tuple[int, float, str, str, bool]:
    t0 = time.perf_counter()
    proc = lifeline.popen(
        cmd,
        shell=True,
        cwd=str(workdir),
        env=envfile.child_env(workdir),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        start_new_session=True,
    )
    if on_start is not None:
        on_start(proc)  # lets /watch off kill a run that is still going
    timed_out = False
    try:
        out, _ = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception as exc:
            from rat.log import warn
            warn("rat.watcher: %s", exc, once="rat.watcher:139")
            proc.kill()
        out, _ = proc.communicate()
    finally:
        lifeline.release(proc)
    lines = (out or "").splitlines()
    tail = "\n".join(lines[-tail_lines:])
    nonempty = [ln.strip() for ln in lines if ln.strip()]
    last_line = nonempty[-1][:140] if nonempty else ("timed out" if timed_out else "")
    ec = proc.returncode if proc.returncode is not None else -1
    return ec, round(time.perf_counter() - t0, 2), last_line, tail, timed_out


class _ProjectWatcher:
    def __init__(
        self,
        store,
        project_dir: Path,
        chat_id: str,
        cmd: str,
        *,
        debounce: float = 0.8,
        poll_interval: float = 0.4,
        timeout: float = 120.0,
        on_change: Callable[[WatchStatus], None] | None = None,
    ) -> None:
        self.store = store
        self.project_dir = project_dir.resolve()
        self.chat_id = chat_id
        self.cmd = cmd.strip()
        self.debounce = max(0.1, debounce)
        self.poll_interval = max(0.05, poll_interval)
        self.timeout = timeout
        self.on_change = on_change
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._halted = threading.Event()  # /watch off: a run still in flight must not report back
        self._proc: subprocess.Popen | None = None
        self._run_now = threading.Event()
        self._thread: threading.Thread | None = None
        self._was_failing = False
        self._status = WatchStatus(str(self.project_dir), self.cmd, True, "idle")

    def status(self) -> WatchStatus:
        with self._lock:
            return self._status

    def set_chat(self, chat_id: str) -> None:
        with self._lock:
            self.chat_id = chat_id

    def trigger(self) -> None:
        self._run_now.set()

    def start(self, run_immediately: bool = True) -> None:
        atomic_write_json(
            _watch_config_file(self.store, self.project_dir),
            {"cmd": self.cmd, "enabled": True, "debounce": self.debounce},
        )
        if run_immediately:
            self._run_now.set()
        self._thread = threading.Thread(target=self._loop, name=f"watch-{self.project_dir.name}", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._halted.set()
        self._stop.set()
        self._run_now.set()
        with self._lock:
            proc = self._proc
        if proc is not None and proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except Exception as exc:
                from rat.log import warn
                warn("rat.watcher: %s", exc, once="rat.watcher:212")
                proc.kill()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=2.0)
        with self._lock:
            self._status = WatchStatus(
                str(self.project_dir),
                self.cmd,
                False,
                "off",
                self._status.exit_code,
                self._status.seconds,
                self._status.last_line,
                self._status.tail,
                time.time(),
                self._status.runs,
            )
            self._persist_status()
        atomic_write_json(
            _watch_config_file(self.store, self.project_dir),
            {"cmd": self.cmd, "enabled": False, "debounce": self.debounce},
        )

    def _persist_status(self) -> None:
        try:
            atomic_write_json(_watch_status_file(self.store, self.project_dir), asdict(self._status))
        except OSError:
            pass

    def execute_once(self) -> WatchStatus:
        with self._lock:
            if self._halted.is_set():
                return self._status
            self._status = WatchStatus(
                str(self.project_dir),
                self.cmd,
                not self._stop.is_set(),
                "running",
                self._status.exit_code,
                self._status.seconds,
                self._status.last_line,
                self._status.tail,
                time.time(),
                self._status.runs,
            )
            self._persist_status()
        self._notify()

        ec, secs, last_line, tail, timed_out = _run_watch_cmd(
            self.cmd, self.project_dir, timeout=self.timeout, on_start=self._set_proc,
        )
        passed = ec == 0 and not timed_out
        state: WatchState = "passed" if passed else "failed"
        with self._lock:
            self._proc = None
            if self._halted.is_set():  # stopped mid-run: keep the saved "off" and write no ledger event
                return self._status
            runs = self._status.runs + 1
            cid = self.chat_id
            self._status = WatchStatus(
                project_dir=str(self.project_dir),
                cmd=self.cmd,
                enabled=not self._stop.is_set(),
                state=state,
                exit_code=ec,
                seconds=secs,
                last_line=last_line or ("timed out" if timed_out else ("ok" if passed else f"exit {ec}")),
                tail=tail,
                updated_at=time.time(),
                runs=runs,
            )
            self._persist_status()

        self._record_ledger(cid, passed=passed, exit_code=ec, last_line=last_line, tail=tail, timed_out=timed_out)
        self._notify()
        return self.status()

    def _set_proc(self, proc: subprocess.Popen) -> None:
        with self._lock:
            self._proc = proc
        if self._halted.is_set():  # /watch off came between the check and the start
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except Exception as exc:
                from rat.log import warn
                warn("rat.watcher: %s", exc, once="rat.watcher:295")
                proc.kill()

    def _record_ledger(self, chat_id: str, *, passed: bool, exit_code: int, last_line: str, tail: str, timed_out: bool) -> None:
        try:
            turn_n = len(self.store.load_turns(self.project_dir, chat_id=chat_id))
            if not passed:
                self._was_failing = True
                snippet = last_line or (tail.splitlines()[-1] if tail else f"exit {exit_code}")
                tag = "timed out" if timed_out else f"exit {exit_code}"
                msg = f"`{self.cmd}` {tag}: {snippet}"
                self.store.append_ledger_events(
                    self.project_dir,
                    [StateEvent(turn=turn_n, type="fact", key="watch_failure", value=msg[:180], source="watch")],
                    chat_id=chat_id,
                )
            elif self._was_failing:
                self._was_failing = False
                self.store.append_ledger_events(
                    self.project_dir,
                    [StateEvent(turn=turn_n, type="fact", key="watch_failure", value=f"resolved: `{self.cmd}` passed", source="watch")],
                    chat_id=chat_id,
                )
        except Exception as exc:
            from rat.log import warn
            warn("rat.watcher: %s", exc, once="rat.watcher:318")
            pass

    def _notify(self) -> None:
        if self.on_change is not None:
            try:
                self.on_change(self.status())
            except Exception as exc:
                from rat.log import warn
                warn("rat.watcher: %s", exc, once="rat.watcher:325")
                pass

    def _loop(self) -> None:
        prev = snapshot_mtimes(self.project_dir)
        pending_since: float | None = None
        while not self._stop.is_set():
            if self._run_now.is_set():
                self._run_now.clear()
                pending_since = None
                self.execute_once()
                prev = snapshot_mtimes(self.project_dir)
                continue
            time.sleep(self.poll_interval)
            if self._stop.is_set():
                break
            cur = snapshot_mtimes(self.project_dir)
            if cur != prev:
                prev = cur
                pending_since = time.monotonic()
            elif pending_since is not None and (time.monotonic() - pending_since) >= self.debounce:
                pending_since = None
                self.execute_once()
                prev = snapshot_mtimes(self.project_dir)


class WatchManager:
    """Process-wide registry of background project sentinels."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._watchers: dict[Path, _ProjectWatcher] = {}

    def get(self, project_dir: Path) -> _ProjectWatcher | None:
        with self._lock:
            return self._watchers.get(project_dir.resolve())

    def start(
        self,
        store,
        project_dir: Path,
        chat_id: str,
        cmd: str,
        *,
        debounce: float = 0.8,
        poll_interval: float = 0.4,
        run_immediately: bool = True,
        on_change: Callable[[WatchStatus], None] | None = None,
    ) -> _ProjectWatcher:
        proj = project_dir.resolve()
        with self._lock:
            old = self._watchers.pop(proj, None)
        if old is not None:
            old.stop()
        w = _ProjectWatcher(
            store,
            proj,
            chat_id,
            cmd,
            debounce=debounce,
            poll_interval=poll_interval,
            on_change=on_change,
        )
        with self._lock:
            self._watchers[proj] = w
        w.start(run_immediately=run_immediately)
        return w

    def stop(self, store, project_dir: Path) -> bool:
        proj = project_dir.resolve()
        with self._lock:
            w = self._watchers.pop(proj, None)
        if w is not None:
            w.stop()
            return True
        cfg_fp = _watch_config_file(store, proj)
        if cfg_fp.is_file():
            try:
                data = json.loads(cfg_fp.read_text(encoding="utf-8"))
                data["enabled"] = False
                atomic_write_json(cfg_fp, data)
            except (OSError, ValueError):
                pass
            return True
        return False

    def stop_all(self) -> None:
        with self._lock:
            items = list(self._watchers.values())
            self._watchers.clear()
        for w in items:
            w.stop()

    def run_now(self, store, project_dir: Path, chat_id: str) -> WatchStatus | None:
        proj = project_dir.resolve()
        w = self.get(proj)
        if w is not None:
            w.set_chat(chat_id)
            return w.execute_once()
        st = load_watch_status(store, proj)
        if st is None or not st.cmd:
            return None
        tmp = _ProjectWatcher(store, proj, chat_id, st.cmd)
        tmp._stop.set()  # do not mark enabled if user only called /watch run on saved cmd
        return tmp.execute_once()


_MANAGER = WatchManager()


def get_watch_manager() -> WatchManager:
    return _MANAGER
