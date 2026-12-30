"""Resource policy: how hard a task is, and whether a lane's quota reading can be trusted.

Pure functions, no I/O. The engine asks `classify_task` for a tier and `quota_trust` (via the probe) for each lane's
reading; `RAT_RESOURCE_POLICY=0` turns the stale-quota skip off, so before/after runs can be compared.

Tiers:
- light: standalone question. Goes to the local model first (existing triage).
- routine: a repo task of ordinary size.
- complex: planning, debugging, a long or sweeping task. Keeps premium lanes even when their quota is unverified.

Quota trust:
- fresh: an exact reading from a recent sync.
- estimated: RAT's own spend model (agy). Ages out only after its pool limit.
- stale: an exact reading older than the pool's limit. Its value may be out of date.
- unknown: no reading, or no timestamp. Treated as "not known", never as zero.
- unlimited: a local lane with no quota (ollama).
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Literal

from rat.intent import classify_intent

Tier = Literal["light", "routine", "complex"]
QuotaTrust = Literal["fresh", "estimated", "stale", "unknown", "unlimited"]

# Exact snapshots older than this are not trusted for default routing. Claude's snapshot is written only when Claude
# Code reports usage, so it ages. Agy's figure is a spend model that is updated on every run, so only a very old
# calibration counts as stale.
QUOTA_STALE_AFTER_S: dict[str, int] = {"claude": 12 * 3600, "agy": 7 * 86400}

_COMPLEX_RE = re.compile(
    r"\b(refactor\w*|architect\w*|migrat\w*|debug\w*|investigat\w*|root[- ]cause|race condition|concurren\w*|"
    r"design|plan|optimi[sz]\w*|security|across (?:the )?(?:repo|codebase|project|files)|"
    r"kiến\s+trúc|tái\s+cấu\s+trúc|thiết\s+kế|tối\s+ưu|điều\s+tra|nguyên\s+nhân\s+gốc|xung\s+đột|"
    r"đồng\s+thời|bảo\s+mật|toàn\s+bộ\s+(?:repo|dự\s+án|codebase)|đập\s+đi\s+xây\s+lại)\b",
    re.IGNORECASE,
)
_LONG_TASK_CHARS = 600
_LIGHT_REPO_CHARS = 120
_LIGHT_REPO_RE = re.compile(
    r"\b(?:typos?|one[- ]lin(?:e|er)|1[- ]line|docstrings?|comments?|whitespace|trailing spaces?|"
    r"format(?:ting)?|lint(?:ing)?|unused import|dead import)\b"
    r"|^(?:read|show|cat|view|list|ls|count|grep|find|check)\s+\S+(?:\s+\S+){0,4}$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class TaskProfile:
    tier: Tier
    reason: str


def policy_enabled() -> bool:
    """RAT_RESOURCE_POLICY=0 restores the old routing (no stale-quota skip). On by default."""
    return os.environ.get("RAT_RESOURCE_POLICY", "1").strip().lower() not in ("0", "false", "no", "off")


def classify_task(prompt: str) -> TaskProfile:
    """Tier a prompt from its text alone. Reuses the intent classifier; adds only the complexity cues."""
    text = (prompt or "").strip()
    if not text:
        return TaskProfile("light", "empty prompt")
    if classify_intent(text) == "local":
        return TaskProfile("light", "standalone question")
    if len(text) >= _LONG_TASK_CHARS or _COMPLEX_RE.search(text):
        return TaskProfile("complex", "planning, debugging or long task")
    if "\n" not in text and len(text) <= _LIGHT_REPO_CHARS and _LIGHT_REPO_RE.search(text):
        return TaskProfile("light", "small repo edit or lookup")
    return TaskProfile("routine", "repo task")


def quota_trust(pool: str, source: str, age_s: int | None, has_numbers: bool) -> QuotaTrust:
    """How far a lane's quota reading can be relied on. `pool` is "claude" or "agy"; `source` is the probe's
    quota_source ("exact", "estimated", "unlimited" or "none")."""
    if source == "unlimited":
        return "unlimited"
    if not has_numbers or age_s is None:
        return "unknown"
    limit = QUOTA_STALE_AFTER_S.get(pool)
    if limit is not None and age_s > limit:
        return "stale"
    return "estimated" if source == "estimated" else "fresh"


def skips_in_default_pass(trust: str, tier: str) -> bool:
    """Whether default routing passes over a lane on its first pass. Only stale readings on light or routine tasks are
    passed over; the lane still serves as a fallback, so nothing is blocked."""
    return trust == "stale" and tier != "complex"
