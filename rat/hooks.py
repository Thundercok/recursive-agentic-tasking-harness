"""Deterministic project-local lifecycle hooks (`.rat/hooks.json`).

Supports three lifecycle events:
  - ``on_turn_complete``: runs after a build/verified turn completes (before surfacing "verified").
  - ``before_apply``: runs before applying worktree patches via ``/apply`` or ``/patch``.
  - ``on_verify_fail``: runs when a turn's verification or project check fails.
"""
from __future__ import annotations

import json
import os
import signal
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from rat import envfile, lifeline
from rat.jsonio import atomic_write_json

HookEvent = Literal["on_turn_complete", "before_apply", "on_verify_fail"]
VALID_HOOK_EVENTS: tuple[HookEvent, ...] = ("on_turn_complete", "before_apply", "on_verify_fail")
WhenClause = Literal["always", "changed", "build"]


@dataclass(frozen=True)
class HookSpec:
    event: HookEvent
    cmd: str
    name: str = ""
    timeout: float = 45.0
    when: WhenClause = "always"

    @property
    def label(self) -> str:
        return self.name or self.cmd.strip().splitlines()[0][:40]


@dataclass(frozen=True)
class HookResult:
    event: HookEvent
    name: str
    cmd: str
    exit_code: int
    seconds: float
    tail: str
    timed_out: bool = False

    @property
    def passed(self) -> bool:
        return self.exit_code == 0 and not self.timed_out

    @property
    def last_line(self) -> str:
        lines = [ln.strip() for ln in self.tail.splitlines() if ln.strip()]
        return lines[-1] if lines else ""


def hooks_file(workdir: Path) -> Path:
    """`.rat/hooks.json`; a project that only has the Agent-P-era `.agent-p/hooks.json` keeps using it."""
    root = workdir.resolve()
    current = root / ".rat" / "hooks.json"
    legacy = root / ".agent-p" / "hooks.json"
    return legacy if (not current.exists() and legacy.is_file()) else current


def _parse_entry(event: HookEvent, raw: object) -> HookSpec | None:
    if isinstance(raw, str):
        cmd = raw.strip()
        return HookSpec(event=event, cmd=cmd) if cmd else None
    if isinstance(raw, dict):
        cmd = str(raw.get("cmd") or raw.get("command") or "").strip()
        if not cmd:
            return None
        name = str(raw.get("name") or "").strip()
        try:
            timeout = max(1.0, float(raw.get("timeout") or 45.0))
        except (TypeError, ValueError):
            timeout = 45.0
        when_raw = str(raw.get("when") or "always").strip().lower()
        when: WhenClause = when_raw if when_raw in ("always", "changed", "build") else "always"  # type: ignore[assignment]
        return HookSpec(event=event, cmd=cmd, name=name, timeout=timeout, when=when)
    return None


class HooksFileError(ValueError):
    """The hooks file exists but is not a JSON object."""


def hooks_file_error(workdir: Path) -> str | None:
    """Why the hooks file cannot be read, or None when it is fine or absent."""
    fp = hooks_file(workdir)
    if not fp.is_file():
        return None
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return f"{fp} could not be read: {exc}"
    if not isinstance(data, dict):
        return f"{fp} is not a JSON object"
    # A misspelt event ("before-apply") or an entry with no "cmd" was skipped without a word, so a check the
    # user set up before /apply never ran. Keys starting with _ or $ are comments.
    unknown = [k for k in data if k not in VALID_HOOK_EVENTS and not str(k).startswith(("_", "$"))]
    if unknown:
        return (f"{fp}: unknown hook event {', '.join(map(repr, unknown))} "
                f"(known: {', '.join(VALID_HOOK_EVENTS)})")
    for ev in VALID_HOOK_EVENTS:
        raw = data.get(ev)
        for item in (raw if isinstance(raw, list) else [] if raw is None else [raw]):
            if _parse_entry(ev, item) is None:
                return f"{fp}: a {ev} hook has no command (write \"cmd\": \"...\" or a plain string)"
    return None


def load_hooks(workdir: Path) -> dict[HookEvent, list[HookSpec]]:
    out: dict[HookEvent, list[HookSpec]] = {ev: [] for ev in VALID_HOOK_EVENTS}
    fp = hooks_file(workdir)
    if not fp.is_file():
        return out
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return out
    if not isinstance(data, dict):
        return out
    for ev in VALID_HOOK_EVENTS:
        raw_list = data.get(ev)
        if isinstance(raw_list, (str, dict)):  # one hook written by hand without the list
            raw_list = [raw_list]
        if not isinstance(raw_list, list):
            continue
        for item in raw_list:
            spec = _parse_entry(ev, item)
            if spec is not None:
                out[ev].append(spec)
    return out


def save_hooks(workdir: Path, hooks: dict[HookEvent, list[HookSpec]]) -> Path:
    fp = hooks_file(workdir)
    payload: dict[str, list[dict[str, object]]] = {}
    for ev in VALID_HOOK_EVENTS:
        items: list[dict[str, object]] = []
        for h in hooks.get(ev, []):
            entry: dict[str, object] = {"cmd": h.cmd}
            if h.name:
                entry["name"] = h.name
            if h.timeout != 45.0:
                entry["timeout"] = h.timeout
            if h.when != "always":
                entry["when"] = h.when
            items.append(entry)
        payload[ev] = items
    fp.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(fp, payload)
    return fp


def _refuse_broken(workdir: Path) -> None:
    # A broken file reads as "no hooks"; saving over it would wipe every hook the user had.
    err = hooks_file_error(workdir)
    if err:
        raise HooksFileError(f"{err}. Fix it by hand first; nothing was changed.")


def add_hook(
    workdir: Path,
    event: HookEvent,
    cmd: str,
    *,
    name: str = "",
    when: WhenClause = "always",
    timeout: float = 45.0,
) -> Path:
    _refuse_broken(workdir)
    hooks = load_hooks(workdir)
    hooks[event].append(HookSpec(event=event, cmd=cmd.strip(), name=name.strip(), timeout=timeout, when=when))
    return save_hooks(workdir, hooks)


def remove_hook(workdir: Path, event: HookEvent, selector: str) -> HookSpec | None:
    _refuse_broken(workdir)
    hooks = load_hooks(workdir)
    items = hooks.get(event, [])
    if not items:
        return None
    sel = selector.strip()
    removed: HookSpec | None = None
    if sel.isdigit():
        idx = int(sel) - 1
        if 0 <= idx < len(items):
            removed = items.pop(idx)
    else:
        # an exact name or command wins; a piece of a command only when it picks out one hook
        hits = [i for i, h in enumerate(items) if sel in (h.name, h.cmd)]
        if not hits:
            hits = [i for i, h in enumerate(items) if sel.lower() in h.cmd.lower()]
        if len(hits) == 1:
            removed = items.pop(hits[0])
    if removed is not None:
        save_hooks(workdir, hooks)
    return removed


def init_hooks_file(workdir: Path) -> tuple[Path, bool]:
    """Create starter `.rat/hooks.json` if missing. Returns `(path, created)`."""
    fp = hooks_file(workdir)
    if fp.is_file():
        return fp, False
    save_hooks(workdir, {ev: [] for ev in VALID_HOOK_EVENTS})
    return fp, True


def run_one_hook(
    spec: HookSpec,
    workdir: Path,
    *,
    extra_env: dict[str, str] | None = None,
    tail_lines: int = 25,
    cwd: Path | None = None,
) -> HookResult:
    t0 = time.perf_counter()
    env = envfile.child_env(workdir)
    env["RAT_HOOK_EVENT"] = spec.event
    if extra_env:
        env.update(extra_env)
    proc = lifeline.popen(
        spec.cmd,
        shell=True,
        cwd=str(cwd or workdir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        start_new_session=True,
    )
    timed_out = False
    try:
        out, _ = proc.communicate(timeout=spec.timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:
            proc.kill()
        out, _ = proc.communicate()
    finally:
        lifeline.release(proc)
    tail = "\n".join((out or "").splitlines()[-tail_lines:])
    return HookResult(
        event=spec.event,
        name=spec.label,
        cmd=spec.cmd,
        exit_code=proc.returncode if proc.returncode is not None else -1,
        seconds=round(time.perf_counter() - t0, 2),
        tail=tail,
        timed_out=timed_out,
    )


def run_hooks(
    event: HookEvent,
    workdir: Path,
    *,
    changed: bool = False,
    mode: str = "build",
    extra_env: dict[str, str] | None = None,
    stop_on_fail: bool = False,
    cwd: Path | None = None,
) -> list[HookResult]:
    """Run configured hooks for `event` matching `changed`/`mode` in `workdir`.

    `cwd` runs the commands elsewhere (a task worktree) while the hooks and .env still come from `workdir`:
    .rat/ is untracked, so a worktree has no hooks file of its own.

    A hooks file that cannot be read gives one failed result instead of none: those hooks are checks the user
    set up (before_apply above all), and a typo must not switch them off without a word."""
    err = hooks_file_error(workdir)
    if err:
        return [HookResult(event=event, name="hooks file", cmd="", exit_code=2, seconds=0.0, tail=err)]
    specs = load_hooks(workdir).get(event, [])
    results: list[HookResult] = []
    for spec in specs:
        if spec.when == "changed" and not changed:
            continue
        if spec.when == "build" and mode != "build":
            continue
        res = run_one_hook(spec, workdir, extra_env=extra_env, cwd=cwd)
        results.append(res)
        if stop_on_fail and not res.passed:
            break
    return results
