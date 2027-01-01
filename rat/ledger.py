"""SLSC-inspired event-sourced Session State Ledger for `wakeup`.

Instead of relying on lossy free-text summaries across agent switches or `/handoff`,
each chat maintains an append-only list of typed state-transition events replayed
deterministically into a canonical `SessionState`.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal

from rat.lanes import DEFAULT_LOCAL_MODEL

EventType = Literal["decision", "constraint", "file_touched", "task_open", "task_done", "fact"]
EventSource = Literal["diff", "user", "ollama", "handoff", "watch"]

VALID_EVENT_TYPES: frozenset[str] = frozenset(
    {"decision", "constraint", "file_touched", "task_open", "task_done", "fact"}
)

# A changed file's path in a unified diff (`+++ b/path` or the `diff --git` header). The header's old path may hold
# spaces: a deleted "old notes.md" is named nowhere else (its +++ line is /dev/null).
DIFF_FILE_RE = re.compile(r"^(?:\+\+\+\s+b/|diff --git a/.+?\s+b/)(.+)$", re.MULTILINE)


@dataclass
class StateEvent:
    turn: int
    type: EventType
    key: str
    value: str
    source: EventSource = "user"


@dataclass
class SessionState:
    decisions: dict[str, str] = field(default_factory=dict)
    constraints: dict[str, str] = field(default_factory=dict)
    files: list[str] = field(default_factory=list)
    open_tasks: dict[str, str] = field(default_factory=dict)
    completed_tasks: dict[str, str] = field(default_factory=dict)
    facts: dict[str, str] = field(default_factory=dict)
    event_count: int = 0

    def is_empty(self) -> bool:
        return not (
            self.decisions
            or self.constraints
            or self.files
            or self.open_tasks
            or self.completed_tasks
            or self.facts
        )

    def badge(self) -> str:
        """Compact 1-line summary for the terminal bottom status bar."""
        parts: list[str] = []
        if self.open_tasks:
            parts.append(f"{len(self.open_tasks)} open")
        if self.constraints:
            parts.append(f"{len(self.constraints)} rules")
        if self.decisions:
            parts.append(f"{len(self.decisions)} dec")
        if self.files:
            parts.append(f"{len(self.files)} files")
        return " · ".join(parts) if parts else ""


def _norm_key(raw: str) -> str:
    cleaned = re.sub(r"\s+", " ", str(raw or "").strip())
    return cleaned[:64]


def _norm_val(raw: str) -> str:
    cleaned = re.sub(r"\s+", " ", str(raw or "").strip())
    return cleaned[:180]


def replay_ledger(events: list[StateEvent]) -> SessionState:
    """Deterministically replay typed state events into a canonical `SessionState`."""
    st = SessionState(event_count=len(events))
    seen_files: set[str] = set()
    # Map lowercase key -> canonical display key for stable overwrites
    dec_keys: dict[str, str] = {}
    con_keys: dict[str, str] = {}
    task_keys: dict[str, str] = {}
    fact_keys: dict[str, str] = {}

    for ev in events:
        etype = ev.type
        k = _norm_key(ev.key)
        v = _norm_val(ev.value)
        if not k and not v:
            continue
        lk = (k or v[:32]).lower()

        if etype == "decision":
            disp = dec_keys.setdefault(lk, k or lk)
            st.decisions[disp] = v or disp
        elif etype == "constraint":
            disp = con_keys.setdefault(lk, k or lk)
            st.constraints[disp] = v or disp
        elif etype == "file_touched":
            path = (k or v).strip()
            if path and path != "/dev/null" and path not in seen_files:
                seen_files.add(path)
                st.files.append(path)
        elif etype == "task_open":
            disp = task_keys.setdefault(lk, k or lk)
            st.completed_tasks.pop(disp, None)
            st.open_tasks[disp] = v or disp
        elif etype == "task_done":
            # Match exact key or substring against open tasks
            matched: str | None = task_keys.get(lk)
            if matched is None:
                for ok_disp, ok_val in list(st.open_tasks.items()):
                    if lk in ok_disp.lower() or lk in ok_val.lower():
                        matched = ok_disp
                        break
            if matched and matched in st.open_tasks:
                prev_val = st.open_tasks.pop(matched)
                st.completed_tasks[matched] = v or prev_val
            else:
                disp = k or lk
                st.completed_tasks[disp] = v or disp
        elif etype == "fact":
            disp = fact_keys.setdefault(lk, k or lk)
            st.facts[disp] = v or disp

    return st


def render_state_block(state: SessionState, project_name: str = "") -> str:
    """Render a compact, deterministic state block for cross-agent injection or `/handoff`."""
    if state.is_empty():
        return ""
    lines = [f"[SESSION STATE LEDGER{f' — {project_name}' if project_name else ''}]"]
    if state.constraints:
        lines.append("Constraints:")
        for k, v in list(state.constraints.items())[-8:]:
            lines.append(f"  - {k}: {v}" if k.lower() != v.lower() else f"  - {v}")
    if state.decisions:
        lines.append("")
        lines.append("Decisions:")
        for k, v in list(state.decisions.items())[-8:]:
            lines.append(f"  - {k}: {v}" if k.lower() != v.lower() else f"  - {v}")
    if state.open_tasks:
        lines.append("")
        lines.append("Open Tasks:")
        for k, v in list(state.open_tasks.items())[-8:]:
            lines.append(f"  - [{k}] {v}" if k.lower() != v.lower() else f"  - {v}")
    if state.files:
        lines.append("")
        lines.append("Files Touched: " + ", ".join(state.files[-12:]))
    if state.facts:
        lines.append("")
        lines.append("Confirmed Facts:")
        for k, v in list(state.facts.items())[-6:]:
            lines.append(f"  - {k}: {v}" if k.lower() != v.lower() else f"  - {v}")
    lines.append("")
    lines.append("[/SESSION STATE LEDGER]")
    return "\n".join(lines)


def extract_diff_events(diff_text: str, turn: int) -> list[StateEvent]:
    """Deterministically extract `file_touched` events from a unified git diff."""
    if not diff_text:
        return []
    events: list[StateEvent] = []
    seen: set[str] = set()
    for m in DIFF_FILE_RE.finditer(diff_text):
        path = m.group(1).strip()
        if path and path != "/dev/null" and path not in seen:
            seen.add(path)
            events.append(StateEvent(turn=turn, type="file_touched", key=path, value=path, source="diff"))
    return events


def parse_ledger_events_json(raw_text: str, turn: int, source: EventSource = "ollama") -> list[StateEvent]:
    """Strict SLSC-style JSON parser for state-transition events (never raises)."""
    if not raw_text or "{" not in raw_text:
        return []
    cleaned = re.sub(r"```(?:json)?\s*|\s*```", "", raw_text).strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start < 0 or end <= start:
        return []
    try:
        obj = json.loads(cleaned[start : end + 1])
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return []
    raw_events = obj.get("events") if isinstance(obj, dict) else None
    if not isinstance(raw_events, list):
        return []
    out: list[StateEvent] = []
    for item in raw_events[:8]:
        if not isinstance(item, dict):
            continue
        etype = str(item.get("type") or "").strip().lower()
        if etype not in VALID_EVENT_TYPES:
            continue
        key = _norm_key(str(item.get("key") or ""))
        val = _norm_val(str(item.get("value") or ""))
        if not key and not val:
            continue
        out.append(StateEvent(turn=turn, type=etype, key=key or val[:32], value=val or key, source=source))  # type: ignore[arg-type]
    return out


def extract_ollama_events(
    prompt: str,
    response: str,
    turn: int,
    local_model: str = DEFAULT_LOCAL_MODEL,
    timeout: float = 10.0,
) -> list[StateEvent]:
    """Zero-cloud-quota structured state event extraction via local Ollama."""
    if not shutil.which("ollama"):
        return []
    if len(prompt.strip()) + len(response.strip()) < 60:
        return []
    sys_prompt = (
        "Extract ONLY durable state transitions from this coding turn as strict JSON:\n"
        '{"events": [{"type": "decision"|"constraint"|"task_open"|"task_done"|"fact", "key": "short-id", "value": "concise fact"}]}\n'
        "Rules: emit 0-3 events ONLY for concrete decisions, user rules/constraints, new/completed tasks, or verified facts. "
        'If nothing durable changed, return {"events": []}. JSON ONLY, no prose.\n\n'
        f"User: {prompt.strip()[:300]}\n"
        f"Agent: {response.strip()[:450]}"
    )
    try:
        proc = subprocess.run(
            ["ollama", "run", local_model, sys_prompt],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return parse_ledger_events_json(proc.stdout, turn=turn, source="ollama")
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        pass
    return []


def _set_aside(path: Path) -> None:
    """Keep an unreadable ledger under another name, so the next save cannot destroy what it held."""
    try:
        path.replace(path.with_name(f"{path.name}.corrupt-{int(time.time())}"))
    except OSError:
        pass


def load_ledger_events(path: Path) -> list[StateEvent]:
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        _set_aside(path)
        return []
    try:
        if not isinstance(data, list):
            _set_aside(path)
            return []
        out: list[StateEvent] = []
        for row in data:
            if not (isinstance(row, dict) and row.get("type") in VALID_EVENT_TYPES):
                continue
            try:  # one malformed row must not empty the whole ledger
                out.append(
                    StateEvent(
                        turn=int(row.get("turn", 0)),
                        type=row["type"],
                        key=str(row.get("key", "")),
                        value=str(row.get("value", "")),
                        source=row.get("source", "user"),
                    )
                )
            except (TypeError, ValueError):
                continue
        return out
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return []


def save_ledger_events(path: Path, events: list[StateEvent]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f"{path.suffix}.tmp.{os.getpid()}.{threading.get_ident()}")  # one per writer
    tmp.write_text(
        json.dumps([asdict(e) for e in events], indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    tmp.replace(path)
