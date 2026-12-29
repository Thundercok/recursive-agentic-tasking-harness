"""Which agent CLIs are installed, and how much quota each has left: what routing and the dock read."""
from __future__ import annotations

import json
import os
import shutil
import time
from pathlib import Path
from typing import Literal

from rat.config import RUNTIME_BINARIES, WakeupConfig
from rat.outcomes import RuntimeStatus
from rat.quota_screen import used_up_note
from rat.resource_policy import quota_trust
from rat.store import WorkspaceStore


def _gemini_signed_in() -> bool:
    """Gemini CLI can run: an API key, Vertex AI, or a Google-account login (most people sign in that way)."""
    if any(os.environ.get(k) for k in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI")):
        return True
    return (Path.home() / ".gemini" / "oauth_creds.json").is_file()


def _none_left(*windows: float | None) -> bool:
    return any(w is not None and w <= 0.0 for w in windows)


def probe_runtimes(cfg: WakeupConfig, store: WorkspaceStore) -> tuple[RuntimeStatus, ...]:
    """Each lane's binary on PATH, its quota left and whether it is fit to route to (quota above the floor)."""
    h5_c, d7_c = store.read_claude_limits()
    agy_raw = store.read_agy_limits()
    now = int(time.time())
    claude_age: int | None = None
    if cfg.claude_limits_file.is_file():
        try:
            cd = json.loads(cfg.claude_limits_file.read_text(encoding="utf-8"))
            if isinstance(cd.get("updated_at"), int):
                claude_age = max(0, now - int(cd["updated_at"]))
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            pass

    floor = cfg.quota_floor_pct
    out: list[RuntimeStatus] = []

    for name, bin_name in RUNTIME_BINARIES.items():
        path = shutil.which(bin_name)
        if not path:
            out.append(RuntimeStatus(name, False, None, False, "not installed"))
            continue

        if name == "codex":  # rat/adapters/codex.py is a placeholder: the CLI being installed does not make it usable
            out.append(RuntimeStatus(name, False, path, False, "found on PATH, not supported by rat yet"))
            continue

        healthy = True
        note = "ready"
        d7_rem: float | None = None
        h5_rem: float | None = None
        q_src: Literal["exact", "estimated", "unlimited", "none"] = "none"
        q_age: int | None = None
        trust = "unknown"

        if name in ("agy-claude", "agy-gemini", "agy-orch"):
            q_lane = "agy-gemini" if name == "agy-orch" else name
            d7_rem, h5_rem = store.effective_agy_quota(q_lane)
            if d7_rem is not None:
                q_src = "estimated"
                upd = (agy_raw.get(q_lane) or {}).get("updated_at")
                if isinstance(upd, (int, float)):
                    q_age = max(0, now - int(upd))
            trust = quota_trust("agy", q_src, q_age, d7_rem is not None or h5_rem is not None)
            low: list[str] = []
            if _none_left(d7_rem, h5_rem) and (used_up := used_up_note(store, cfg, q_lane)):
                healthy = False
                note = used_up
            else:
                if d7_rem is not None and d7_rem < floor:
                    healthy = False
                    low.append(f"7d ~{d7_rem:.0f}%")
                if h5_rem is not None and h5_rem < floor:
                    healthy = False
                    low.append(f"5h ~{h5_rem:.0f}%")
                if low:
                    note = "quota low (" + ", ".join(low) + ")"
                elif d7_rem is not None:
                    note = f"7d ~{d7_rem:.0f}%" + (f" · 5h ~{h5_rem:.0f}%" if h5_rem is not None else "")
        elif name == "claude":
            d7_rem, h5_rem = d7_c, h5_c
            if d7_rem is not None or h5_rem is not None:
                q_src = "exact"
                q_age = claude_age
            trust = quota_trust("claude", q_src, q_age, d7_rem is not None or h5_rem is not None)
            low = []
            if d7_rem is not None and d7_rem < floor:
                healthy = False
                low.append(f"7d {d7_rem:.0f}%")
            if h5_rem is not None and h5_rem < floor:
                healthy = False
                low.append(f"5h {h5_rem:.0f}%")
            if _none_left(d7_rem, h5_rem) and (used_up := used_up_note(store, cfg, "claude")):
                healthy = False
                note = used_up
            elif low:
                note = "quota low (" + ", ".join(low) + ")"
            elif d7_rem is not None or h5_rem is not None:
                note = f"7d {d7_rem:.0f}% · 5h {h5_rem:.0f}%" if (d7_rem is not None and h5_rem is not None) else "ready"
        elif name == "gemini":
            if not _gemini_signed_in():
                healthy = False
                note = "needs GEMINI_API_KEY or a `gemini` sign-in"
        elif name == "ollama":
            q_src = "unlimited"
            trust = quota_trust("", q_src, None, False)
            note = f"∞ local · 0 quota · {cfg.local_model}"

        out.append(RuntimeStatus(name, True, path, healthy, note, d7_rem=d7_rem, h5_rem=h5_rem, quota_source=q_src, quota_age_seconds=q_age, quota_trust=trust))
    return tuple(out)
