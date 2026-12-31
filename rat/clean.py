"""Clean old raw logs, backups, cache_dedup, images, unused Desk attachments, and orphan worktrees (`rat clean`).

Leaf module: imports only stdlib + `rat.turn_spec`. Never deletes chats, runlog, quotas, or settings.
"""
from __future__ import annotations

import json
import re
import shutil
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from rat.turn_spec import live_turns

_CUT_PATCH_RE = re.compile(r"\[diff cut: whole diff in ([^\]]+)\]")


@dataclass(frozen=True)
class Item:
    path: Path
    bytes: int
    why: str
    mtime: float = 0.0


def _protected_paths(state_dir: Path, cutoff: float) -> set[Path]:
    """Paths that must never be deleted: live turns, pending worktrees, and patches referenced by kept turns."""
    keep: set[Path] = set()
    turns_dir = state_dir / "turns"
    if turns_dir.is_dir():
        for spec in live_turns(turns_dir):
            if getattr(spec, "events_path", ""):
                keep.add(Path(spec.events_path).resolve())
    pending_file = state_dir / "pending_worktrees.json"
    if pending_file.is_file():
        try:
            rows = json.loads(pending_file.read_text(encoding="utf-8"))
            for r in rows if isinstance(rows, list) else []:
                if isinstance(r, dict):
                    if r.get("worktree_path"):
                        keep.add(Path(str(r["worktree_path"])).resolve())
                    if r.get("task_id"):
                        keep.add((state_dir / "raw" / f"{r['task_id']}.json").resolve())
        except (OSError, ValueError):
            pass

    raw_dir = state_dir / "raw"
    if raw_dir.is_dir():
        for fp in raw_dir.glob("*.json"):
            try:
                if fp.stat().st_mtime >= cutoff:
                    data = json.loads(fp.read_text(encoding="utf-8", errors="ignore"))
                    df = data.get("diff_file") if isinstance(data, dict) else None
                    if isinstance(df, str) and df.strip():
                        keep.add((raw_dir / df.strip()).resolve())
            except (OSError, ValueError):
                continue

    sessions_dir = state_dir / "sessions"
    if sessions_dir.is_dir():
        for cf in sessions_dir.glob("*/*.jsonl"):
            try:
                lines = cf.read_text(encoding="utf-8", errors="ignore").splitlines()
            except OSError:
                continue
            for idx, ln in enumerate(lines):
                if "[diff cut: whole diff in " not in ln:
                    continue
                is_last = idx == len(lines) - 1
                try:
                    row = json.loads(ln)
                    ts = datetime.fromisoformat(str(row.get("timestamp") or "")).timestamp()
                except (ValueError, TypeError, AttributeError):
                    ts = 0.0
                if is_last or ts >= cutoff:
                    for m in _CUT_PATCH_RE.finditer(ln):
                        keep.add(Path(m.group(1).strip()).resolve())
    return keep


def _old_unused(state_dir: Path, sub: str, cutoff: float) -> list[Item]:
    """Files in `sub` (`attachments/`: files attached in the Web Desk; `images/`: pictures for a prompt) older than
    `cutoff` whose name no saved chat (`sessions/`) and no live turn (`turns/`) mentions: a chat that names one may
    be read again (/replay, a retry, the picture opened from the chat). Names carry a content hash, so a match by
    name is exact."""
    d = state_dir / sub
    if not d.is_dir():
        return []
    old: list[Item] = []
    for fp in d.iterdir():
        try:
            st = fp.stat()
        except OSError:
            continue
        if fp.is_file() and st.st_mtime < cutoff:
            old.append(Item(path=fp, bytes=st.st_size, why=sub, mtime=st.st_mtime))
    if not old:
        return []
    names = {it.path.name for it in old}
    used: set[str] = set()
    for sub, pattern in (("sessions", "**/*.jsonl"), ("turns", "**/*")):
        for f in (state_dir / sub).glob(pattern) if (state_dir / sub).is_dir() else ():
            try:
                text = f.read_text(encoding="utf-8", errors="ignore") if f.is_file() else ""
            except OSError:
                continue
            used.update(n for n in names - used if n in text)
            if used == names:
                return []
    return [it for it in old if it.path.name not in used]


def find_old(state_dir: Path, days: int = 14, now: float | None = None) -> list[Item]:
    """List old files in `raw/`, `backups/` and `cache_dedup/` older than `days`, and attachments and images as old
    that no chat mentions."""
    cutoff = (now if now is not None else time.time()) - days * 86400
    keep = _protected_paths(state_dir, cutoff)
    items: list[Item] = _old_unused(state_dir, "attachments", cutoff) + _old_unused(state_dir, "images", cutoff)
    for sub, why in (("raw", "raw"), ("backups", "backups"), ("cache_dedup", "cache_dedup")):
        d = state_dir / sub
        if not d.is_dir():
            continue
        for fp in d.iterdir():
            if not fp.is_file():
                continue
            try:
                st = fp.stat()
            except OSError:
                continue
            if st.st_mtime < cutoff and fp.resolve() not in keep:
                items.append(Item(path=fp, bytes=st.st_size, why=why, mtime=st.st_mtime))
    return sorted(items, key=lambda i: (i.why, i.mtime))


def _fmt_bytes(n: int) -> str:
    if n >= 1_000_000_000:
        return f"{n / 1e9:.2f} GB"
    if n >= 1_000_000:
        return f"{n / 1e6:.1f} MB"
    if n >= 1_000:
        return f"{n / 1e3:.1f} KB"
    return f"{n} B"


def format_clean_report(items: list[Item], days: int, deleted: bool = False) -> str:
    if not items:
        return f"Nothing older than {days} days to clean."
    groups: dict[str, list[Item]] = {}
    for it in items:
        groups.setdefault(it.why, []).append(it)
    lines = [f"{'Cleaned' if deleted else 'Would clean'} {len(items)} item(s) older than {days} days ({_fmt_bytes(sum(i.bytes for i in items))}):"]
    for why, grp in groups.items():
        oldest = min(i.mtime for i in grp)
        dt = datetime.fromtimestamp(oldest).strftime("%Y-%m-%d") if oldest > 0 else "unknown"
        lines.append(f"  {why:<12} {len(grp):>5} file(s)  {_fmt_bytes(sum(i.bytes for i in grp)):>10}  (oldest {dt})")
    if not deleted:
        lines.append("Note: /replay and /undo stop working for cleaned turns (/cost is unaffected).")
        lines.append("Run `rat clean --yes` to delete.")
    return "\n".join(lines)


def run_clean(state_dir: Path, days: int = 14, yes: bool = False) -> int:
    items = find_old(state_dir, days=days)
    if yes:
        for it in items:
            try:
                if it.path.is_dir():
                    shutil.rmtree(it.path, ignore_errors=True)
                else:
                    it.path.unlink(missing_ok=True)
            except OSError:
                pass
    print(format_clean_report(items, days=days, deleted=yes))
    return 0
