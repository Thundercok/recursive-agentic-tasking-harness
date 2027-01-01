"""The RAT_PTR_* settings (docs/CONFIG.md). Read on every call, so a test or a run can change them."""
from __future__ import annotations

import os


def _float(name: str, default: float) -> float:
    try:
        value = float(os.environ.get(name, "") or default)
    except ValueError:
        return default
    return value if value >= 0 else default


def enabled() -> bool:
    """RAT_PTR=1 offers the pointer tools to the Ollama lane and adds the pointer hint to prompts. Default off."""
    return os.environ.get("RAT_PTR", "0").strip().lower() in ("1", "true", "yes", "on")


def ask_cloud() -> bool:
    """RAT_PTR_ASK_CLOUD=1 lets `ask` fall back to a cheap cloud lane when no local model is ready. Default off."""
    return os.environ.get("RAT_PTR_ASK_CLOUD", "0").strip().lower() in ("1", "true", "yes", "on")


def store_override() -> str:
    return os.environ.get("RAT_PTR_STORE", "").strip()


def workdir_override() -> str:
    return os.environ.get("RAT_PTR_WORKDIR", "").strip()


def session_ns() -> str:
    """RAT_PTR_NS names the child session a pointer tool runs in, over the folder binding (rat.ptr.session)."""
    return os.environ.get("RAT_PTR_NS", "").strip()


def agent_name() -> str:
    return os.environ.get("RAT_PTR_AGENT", "").strip() or "cli"


def max_blob_bytes() -> int:
    return int(_float("RAT_PTR_MAX_BLOB_MB", 20) * 1024 * 1024)


def derived_max_bytes() -> int:
    return int(_float("RAT_PTR_DERIVED_MAX_MB", 200) * 1024 * 1024)


def gc_grace_days() -> float:
    return _float("RAT_PTR_GC_GRACE_DAYS", 14)


def write_namespaces() -> tuple[str, ...]:
    """Ref prefixes a writer may set (RAT_PTR_WRITE_NS, comma-separated). Empty: any name."""
    raw = os.environ.get("RAT_PTR_WRITE_NS", "")
    return tuple(p.strip() for p in raw.split(",") if p.strip())


def _int(name: str, default: int) -> int:
    try:
        value = int(os.environ.get(name, "") or default)
    except ValueError:
        return default
    return value if value > 0 else default


def deref_budget() -> int:
    """RAT_PTR_DEREF_BUDGET: tokens a child may read with deref and ask before they are refused. Default 40000."""
    return _int("RAT_PTR_DEREF_BUDGET", 40_000)


def rebase() -> bool:
    """RAT_PTR_REBASE=0 makes a /tree step whose inputs changed under it only warn instead of running once more."""
    return os.environ.get("RAT_PTR_REBASE", "1").strip().lower() not in ("0", "false", "no", "off")


def session_ttl_s() -> float:
    """RAT_PTR_SESSION_TTL_S: after this many seconds a child session whose process is gone is ignored. Default 6 h."""
    return _float("RAT_PTR_SESSION_TTL_S", 6 * 3600.0)
