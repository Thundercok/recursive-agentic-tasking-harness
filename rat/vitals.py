"""Unified session health ("chat vitals") meter for Claude Code AND Antigravity.

Features:
  - Shows remaining context (`còn X%`) from exact API token counts (no guessing).
  - Auto-detects both Claude Code (`~/.claude/projects/**/*.jsonl`, 200k default window)
    and Antigravity (`~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl`, 1M window).
  - Diacritic-safe Vietnamese + English user-correction detection (`"không dùng"` != `"không đúng"`).
  - Linear-time token estimator for raw text (500k-char paste < 0.1s).
"""
from __future__ import annotations

import argparse
import json
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

HealthLevel = Literal["green", "yellow", "red"]
SessionSource = Literal["claude", "antigravity"]

EN_PATTERNS = (
    "still wrong",
    "that's wrong",
    "not what i",
    "doesn't work",
    "does not work",
    "try again",
    "you forgot",
    "i said",
    "again?",
    "still broken",
    "broken again",
    "now broken",
    "broke",
    "didn't fix",
    "did not fix",
    "regressed",
    "caused a regression",
    "introduced a regression",
    "wrong file",
    "revert that",
    "revert this",
    "revert it",
    "revert your",
    "wtf",
    "you fucked",
)
VI_PATTERNS_ACCENTED = (
    "vẫn sai",
    "sai rồi",
    "chưa đúng",
    "không đúng",
    "không phải cái",
    "lại sai",
    "làm lại",
    "vẫn chưa",
    "không chạy",
    "vẫn lỗi",
    "hỏng rồi",
    "lỗi rồi",
)
VI_PATTERNS_PLAIN = (
    "van sai",
    "sai roi",
    "chua dung",
    "khong dung",
    "khong phai cai",
    "lai sai",
    "lam lai",
    "van chua",
    "khong chay",
    "van loi",
    "hong roi",
    "loi roi",
)


def _phrase_re(patterns: tuple[str, ...]) -> re.Pattern[str]:
    """Whole-word match of any phrase; a phrase inside quotes ("a 'try again' button") is not the user speaking."""
    alts = "|".join(re.escape(p) for p in patterns)
    return re.compile(rf"(?<![\w'\"“‘])(?:{alts})(?!\w)(?!['\"”](?!\w))")


_EN_RE = _phrase_re(EN_PATTERNS)
_VI_ACCENTED_RE = _phrase_re(VI_PATTERNS_ACCENTED)
_VI_PLAIN_RE = _phrase_re(VI_PATTERNS_PLAIN)


def normalize_plain(text: str) -> str:
    decomposed = unicodedata.normalize("NFD", text.lower())
    stripped = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return stripped.replace("đ", "d").replace("’", "'")


def estimate_tokens(text: str) -> int:
    """Fast O(n) token estimate, chunking long whitespace-free runs to 256 chars."""
    if not text:
        return 0
    total = 0
    for piece in text.split():
        if len(piece) <= 256:
            total += max(1, (len(piece) + 3) // 4)
        else:
            for i in range(0, len(piece), 256):
                chunk = piece[i : i + 256]
                total += max(1, (len(chunk) + 3) // 4)
    return total


# Said alone it means "run it again": in the user's own chats it nearly always follows a crash or a used-up limit.
_ONLY_RETRY = re.compile(r"\W*(?:(?:ok|okay|yes|please|pls)\W+)*try again(?:\W+(?:please|pls|now))*\W*")


def is_correction(text: str) -> bool:
    """Return True if the user is telling the assistant its previous answer was wrong."""
    low = unicodedata.normalize("NFC", text).lower().replace("’", "'")
    if _ONLY_RETRY.fullmatch(low):
        return False
    # Plain (accent-free) phrases are matched on the text as typed, so "không dùng" never reads as "khong dung".
    return bool(_EN_RE.search(low) or _VI_ACCENTED_RE.search(low) or _VI_PLAIN_RE.search(low))


@dataclass(frozen=True)
class SessionVitals:
    source: SessionSource
    context_tokens: int
    context_limit: int
    context_pct: float
    remaining_pct: float
    compactions: int
    corrections: int
    level: HealthLevel

    def format_bar(self) -> str:
        glyph = {"green": "●", "yellow": "◐", "red": "✕"}[self.level]
        tag = "Claude" if self.source == "claude" else "Antigravity"
        used_k = f"{self.context_tokens // 1000}k" if self.context_tokens >= 1000 else str(self.context_tokens)
        lim_k = f"{self.context_limit // 1000}k"
        filled = max(0, min(10, round(self.remaining_pct / 10.0)))
        bar = "█" * filled + "░" * (10 - filled)
        return (
            f"{glyph} [{tag}] còn {self.remaining_pct:.0f}% {bar} ({used_k}/{lim_k}) "
            f"· comp {self.compactions} · fix {self.corrections}"
        )


def compute_level(context_pct: float, compactions: int, corrections: int) -> HealthLevel:
    if context_pct >= 80.0 or compactions >= 3 or corrections >= 6:
        return "red"
    if context_pct >= 55.0 or compactions >= 1 or corrections >= 3:
        return "yellow"
    return "green"


def _extract_claude_user_text(entry: dict) -> str:
    msg = entry.get("message")
    if not isinstance(msg, dict) or msg.get("role") != "user":
        return ""
    content = msg.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text"]
        return "\n".join(p for p in parts if p)
    return ""


_CLAUDE_1M_MARKERS = ("1m", "opus-4-6", "opus-4.6", "opus-5", "sonnet-4-6", "sonnet-4.6", "sonnet-5")


def _infer_claude_context_limit(model_name: str, observed_tokens: int) -> int:
    low = (model_name or "").lower()
    if any(m in low for m in _CLAUDE_1M_MARKERS) or observed_tokens > 200_000:
        return 1_000_000
    return 200_000


def inspect_claude_session(jsonl_path: Path, context_limit: int | None = None) -> SessionVitals:
    latest_ctx = 0
    latest_model = ""
    compactions = 0
    corrections = 0
    saw_assistant = False

    for ln in jsonl_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if not ln.strip():
            continue
        try:
            obj = json.loads(ln)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue

        if obj.get("isCompactSummary") or obj.get("subtype") == "compact_boundary":
            compactions += 1

        msg = obj.get("message")
        if isinstance(msg, dict):
            role = msg.get("role")
            if role == "assistant":
                saw_assistant = True
                if isinstance(msg.get("model"), str) and msg["model"]:
                    latest_model = msg["model"]
                usage = msg.get("usage")
                if isinstance(usage, dict):
                    ctx = sum(
                        int(usage.get(k, 0))
                        for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")
                        if isinstance(usage.get(k), int)
                    )
                    if ctx > 0:
                        latest_ctx = ctx
            elif role == "user" and saw_assistant and not obj.get("isCompactSummary"):
                utext = _extract_claude_user_text(obj)
                if utext and is_correction(utext):
                    corrections += 1

    eff_limit = context_limit if context_limit is not None else _infer_claude_context_limit(latest_model, latest_ctx)
    pct = min(100.0, (latest_ctx / max(1, eff_limit)) * 100.0)
    rem = max(0.0, 100.0 - pct)
    return SessionVitals(
        source="claude",
        context_tokens=latest_ctx,
        context_limit=eff_limit,
        context_pct=round(pct, 1),
        remaining_pct=round(rem, 1),
        compactions=compactions,
        corrections=corrections,
        level=compute_level(pct, compactions, corrections),
    )


def inspect_antigravity_session(jsonl_path: Path, context_limit: int = 640_000) -> SessionVitals:
    latest_ctx = 0
    prev_ctx = 0
    compactions = 0
    corrections = 0
    saw_assistant = False

    for ln in jsonl_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        if not ln.strip():
            continue
        try:
            obj = json.loads(ln)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue

        typ = obj.get("type")
        if typ == "PLANNER_RESPONSE":
            saw_assistant = True
            ctx = int(obj.get("input_tokens") or 0) + int(obj.get("cache_read_tokens") or 0)
            if ctx > 0:
                # Detect sharp context drop (>40%) as compaction
                if prev_ctx > 50_000 and ctx < prev_ctx * 0.6:
                    compactions += 1
                prev_ctx = ctx
                latest_ctx = ctx
        elif typ == "USER_INPUT" and saw_assistant:
            utext = str(obj.get("content") or "")
            if utext and is_correction(utext):
                corrections += 1

    pct = min(100.0, (latest_ctx / max(1, context_limit)) * 100.0)
    rem = max(0.0, 100.0 - pct)
    return SessionVitals(
        source="antigravity",
        context_tokens=latest_ctx,
        context_limit=context_limit,
        context_pct=round(pct, 1),
        remaining_pct=round(rem, 1),
        compactions=compactions,
        corrections=corrections,
        level=compute_level(pct, compactions, corrections),
    )


def inspect_session(jsonl_path: Path, context_limit: int | None = None) -> SessionVitals:
    """Auto-detect Claude Code vs Antigravity transcript format."""
    for ln in jsonl_path.read_text(encoding="utf-8", errors="ignore").splitlines()[:20]:
        if not ln.strip():
            continue
        try:
            obj = json.loads(ln)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and obj.get("type") in ("USER_INPUT", "PLANNER_RESPONSE", "GENERIC"):
            return inspect_antigravity_session(jsonl_path, context_limit or 640_000)
    return inspect_claude_session(jsonl_path, context_limit)


def find_latest_sessions() -> dict[SessionSource, Path | None]:
    import time

    claude_root = Path.home() / ".claude" / "projects"
    agy_root = Path.home() / ".gemini" / "antigravity" / "brain"

    def _newest(paths: list[Path]) -> Path | None:
        return max(paths, key=lambda p: p.stat().st_mtime) if paths else None

    c_files = list(claude_root.rglob("*.jsonl")) if claude_root.exists() else []
    a_files = list(agy_root.glob("*/.system_generated/logs/transcript.jsonl")) if agy_root.exists() else []

    # For Antigravity, prefer the highest-context session active in the last 30 min
    # (so background/helper tabs don't shadow the main active chat).
    agy_pick: Path | None = None
    if a_files:
        now = time.time()
        recent = [p for p in a_files if now - p.stat().st_mtime < 1800]
        pool = recent or a_files
        best_ctx = -1
        for p in pool:
            v = inspect_antigravity_session(p)
            if v.context_tokens > best_ctx:
                best_ctx = v.context_tokens
                agy_pick = p

    return {"claude": _newest(c_files), "antigravity": agy_pick}


def _read_cached_limits() -> tuple[str | None, str | None]:
    from rat.config import load_config
    from rat.quota_store import read_claude_limits_file

    h5, d7 = read_claude_limits_file(load_config().claude_limits_file)
    return (f"{int(h5)}%" if h5 is not None else None, f"{int(d7)}%" if d7 is not None else None)


def format_compact_status() -> str:
    """One-line always-visible prompt badge: `● C:49% A:50% 5h:82% 7d:82%`."""
    latest = find_latest_sessions()
    parts: list[str] = []
    worst = "green"
    rank = {"green": 0, "yellow": 1, "red": 2}
    if latest["claude"] is not None:
        cv = inspect_claude_session(latest["claude"])
        parts.append(f"C:{cv.remaining_pct:.0f}%")
        if rank[cv.level] > rank[worst]:
            worst = cv.level
    if latest["antigravity"] is not None:
        av = inspect_antigravity_session(latest["antigravity"])
        parts.append(f"A:{av.remaining_pct:.0f}%")
        if rank[av.level] > rank[worst]:
            worst = av.level
    h5_s, d7_s = _read_cached_limits()
    if h5_s:
        parts.append(f"5h:{h5_s}")
    if d7_s:
        parts.append(f"7d:{d7_s}")
    dot = {"green": "●", "yellow": "◐", "red": "✕"}[worst]
    return f"{dot} " + " ".join(parts) if parts else ""


def main() -> None:
    p = argparse.ArgumentParser(description="Inspect Claude Code and Antigravity session vitals.")
    p.add_argument("session_jsonl", type=Path, nargs="?", default=None, help="Optional .jsonl path (default: latest of both)")
    p.add_argument("--context-limit", type=int, default=None)
    p.add_argument("--compact", action="store_true", help="Compact one-line status for shell RPROMPT")
    args = p.parse_args()

    if args.compact:
        out = format_compact_status()
        if out:
            print(out)
        return

    if args.session_jsonl is not None:
        print(inspect_session(args.session_jsonl, context_limit=args.context_limit).format_bar())
        return

    latest = find_latest_sessions()
    h5_s, d7_s = _read_cached_limits()
    shown = False
    for src, path in latest.items():
        if path is not None:
            v = inspect_claude_session(path) if src == "claude" else inspect_antigravity_session(path)
            line = v.format_bar()
            if src == "claude" and (h5_s or d7_s):
                line += f" · 5h còn {h5_s or '-'} · 7d còn {d7_s or '-'}"
            print(line)
            shown = True
    if not shown:
        print("No Claude Code or Antigravity session logs found.")


if __name__ == "__main__":
    main()
