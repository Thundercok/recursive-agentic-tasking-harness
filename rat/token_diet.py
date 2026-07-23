"""Token diet engine: facade over surgical slicing and repo radar, plus local intercepts and the ledger report."""
from __future__ import annotations

import re
from rat.style import BOLD, C_ACCENT, C_ARCH, C_ASK, C_MUTED, C_OK, C_WARN, RESET
from rat.token_diet_surgical import (
    SurgicalAttachmentResult,
    is_diet_bypassed,
    CandidateTarget,
    expand_surgical_attachments,
)
from rat.token_diet_radar import (
    scout_candidate_targets,
    build_repo_radar,
)

# A facade: callers import the surgical and radar helpers from here.
__all__ = [
    "SurgicalAttachmentResult", "is_diet_bypassed", "CandidateTarget", "expand_surgical_attachments",
    "scout_candidate_targets", "build_repo_radar", "detect_local_action",
]


def detect_local_action(prompt: str) -> tuple[str, str] | None:
    """Detect direct git/test chores that can run locally for 0 cloud tokens."""
    low = re.sub(r"\s+", " ", prompt.strip().lower()).rstrip(".!?")
    if low in ("git status", "check git status"):
        return "!git status -s", "run `git status -s` locally (0 tok)"
    if low in ("git diff", "show git diff"):
        return "/diff", "show local git diff (0 tok)"
    if low in ("git push",):
        return "!git push", "run `git push` locally (0 tok)"
    if low in ("git commit", "commit push", "commit and push", "git commit push"):
        return "/commit", "draft commit via local Ollama (0 cloud tok)"
    if low in ("pytest", "run pytest", "chạy pytest"):
        return "!.venv/bin/python -m pytest -q tests/test_rat.py", "run pytest locally (0 tok)"
    return None


def format_diet_report(stats: dict[str, int] | None, *, paused: bool = False) -> str:
    d = stats or {}
    lean = int(d.get("lean_saved_tokens") or 0)
    cache = int(d.get("cache_read_tokens") or 0)
    dedup = int(d.get("dedup_saved_tokens") or 0)
    slc = int(d.get("slice_saved_tokens") or 0)
    rad = int(d.get("radar_saved_tokens") or 0)
    logc = int(d.get("log_compress_saved_tokens") or 0)
    loc = int(d.get("local_intercept_saved_tokens") or 0)
    ho = int(d.get("handoff_saved_tokens") or 0)
    # Cache reads are billed cheaper, not avoided, so they stay out of the saved total.
    tot = lean + dedup + slc + rad + logc + loc + ho
    status_tag = f" {C_WARN}[paused]{RESET}" if paused else f" {C_OK}[auto]{RESET}"
    lines = [
        f"{BOLD}Token Diet Ledger{RESET}{status_tag}",
        f"{C_MUTED}" + ("─" * 52) + f"{RESET}",
        f"  {C_MUTED}kv cache reads (not counted):{RESET} {cache:>9,} tok",
        f"  {C_OK}turn/attach dedup:{RESET}     {dedup:>9,} tok",
        f"  {C_WARN}multi-lang slicing:{RESET}    {slc:>9,} tok",
        f"  {C_ACCENT}repo radar:{RESET}            {rad:>9,} tok",
        f"  {C_ACCENT}log compression:{RESET}       {logc:>9,} tok",
        f"  {C_ACCENT}lean skill strip:{RESET}      {lean:>9,} tok",
        f"  {C_ARCH}local intercepts:{RESET}      {loc:>9,} tok",
        f"  {C_ASK}handoff compactions:{RESET}   {ho:>9,} tok",
        f"{C_MUTED}" + ("─" * 52) + f"{RESET}",
        f"  {BOLD}{C_OK}total saved:{RESET}           {tot:>9,} tok",
    ]
    return "\n".join(lines)
