"""Cache- and health-aware context lifecycle controller for stateful agent threads.

Replaces fixed-threshold context rotation with a marginal keep-vs-reset cost model priced in
uncached-equivalent tokens, using KV-cache warmth, expected tool-call fanout, and `ChatHealth`.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from rat.health import ChatHealth
from rat.lanes import canonical
from rat.multilang_slicer import detect_language, multilang_code_outline
from rat.store import SessionTurn
from rat.token_diet_surgical import _python_ast_outline
from rat.vitals import estimate_tokens

Action = Literal["keep", "cold_reset", "surgical_reset", "isolate_subchat"]

_KW_RE = re.compile(r"\b[a-zA-Z_][a-zA-Z0-9_./-]{3,}\b")

CACHE_READ_ALPHA = 0.10
DEFAULT_TTL_SECONDS = 300.0
CLAUDE_TTL_SECONDS = 3600.0  # measured: Claude resumes up to 60 min idle stay cheap (write share 3%)
MIN_CONTEXT_TOKENS = 20_000
COLD_RESET_MIN_CTX = 25_000
COLD_RESET_MIN_SAVING = 15_000
SURGICAL_RESET_MIN_SAVING = 25_000
SURGICAL_RESET_MIN_RATIO = 0.40
ISOLATE_MIN_CTX = 40_000
TOPIC_SHIFT_JACCARD = 0.08
SURGICAL_SYNDROMES = frozenset({"sludge", "thrashing", "bloat"})


@dataclass(frozen=True)
class ContextInputs:
    lane: str
    mode: str                 # build | plan | ask | architect
    task_tier: str            # light | routine | complex
    context_tokens: int       # health.last_tokens
    seed_tokens: int          # estimated tokens of clean reset seed + working set
    idle_seconds: float | None
    health: ChatHealth
    prompt_overlap: float     # Jaccard(prompt, last 2 turns), 0..1
    active_files: tuple[str, ...]
    hard_cap: int             # profile.rotate_tokens (0 = disabled)
    cache_known: bool = False
    has_working_set: bool = False
    ttl_seconds: float | None = None


@dataclass(frozen=True)
class ContextDecision:
    action: Action
    keep_cost: int
    reset_cost: int
    net_saving: int
    is_cold: bool
    reason: str


def enabled() -> bool:
    return os.environ.get("RAT_CONTEXT_POLICY", "1").strip().lower() not in ("0", "false", "no", "off")


def _env_float(name: str, default: float) -> float:
    try:
        return max(0.0, float(os.environ.get(name, str(default))))
    except ValueError:
        return default


def expected_calls(mode: str, task_tier: str) -> int:
    m = (mode or "build").strip().lower()
    if m in ("ask", "plan", "architect"):
        return 2
    return {"light": 3, "routine": 6, "complex": 10}.get((task_tier or "routine").strip().lower(), 6)


_DEFAULT_TURN_TOKEN_CAPS: dict[str, int] = {"light": 200_000, "routine": 500_000, "complex": 1_000_000}
_DEFAULT_TURN_MODEL_CALLS: dict[str, int] = {"light": 20, "routine": 40, "complex": 60}


def _env_opt_int(name: str, default: int) -> int | None:
    raw = os.environ.get(name)
    if (raw is None or not raw.strip()) and name.startswith("RAT_"):
        raw = os.environ.get("AGENT_P_" + name[4:])  # legacy name
    if raw is None or not raw.strip():
        return default
    try:
        val = int(raw.strip())
    except ValueError:
        return default
    return val if val > 0 else None


def default_turn_caps(mode: str, task_tier: str) -> tuple[int | None, int | None]:
    """Safety circuit-breaker `(turn_token_cap, max_model_calls)` for non-ladder turns.

    Overridable via `RAT_TURN_TOKEN_CAP` and `RAT_MAX_MODEL_CALLS` (legacy `AGENT_P_*` still read) (`0` disables).
    """
    m = (mode or "build").strip().lower()
    t = (task_tier or "routine").strip().lower()
    if m in ("ask", "plan", "architect"):
        tok_default, calls_default = 250_000, 12
    else:
        tok_default = _DEFAULT_TURN_TOKEN_CAPS.get(t, 500_000)
        calls_default = _DEFAULT_TURN_MODEL_CALLS.get(t, 40)
    return _env_opt_int("RAT_TURN_TOKEN_CAP", tok_default), _env_opt_int("RAT_MAX_MODEL_CALLS", calls_default)


def prompt_overlap_score(prompt: str, recent_turns: list[SessionTurn]) -> float:
    """Jaccard keyword overlap between the incoming prompt and the last 2 turns (1.0 when too short to tell)."""
    if len(recent_turns) < 2:
        return 1.0
    p_kw = set(_KW_RE.findall((prompt or "").lower()))
    r_kw = set(_KW_RE.findall(" ".join((t.prompt or "") for t in recent_turns[-2:]).lower()))
    if len(p_kw) < 3 or len(r_kw) < 3:
        return 1.0
    return len(p_kw & r_kw) / max(1, len(p_kw | r_kw))


def idle_seconds_for_lane(
    turns: list[SessionTurn],
    lane: str,
    *,
    now: datetime | None = None,
) -> float | None:
    """Seconds elapsed since the last recorded turn on `lane`, or None if unavailable."""
    want = canonical(lane) if lane else ""
    last_ts = ""
    for t in reversed(turns):
        if not want or canonical(t.agent or "") == want:
            if t.timestamp:
                last_ts = t.timestamp
                break
    if not last_ts:
        return None
    try:
        ts = datetime.fromisoformat(last_ts.replace("Z", "+00:00"))
    except ValueError:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    ref = now if now is not None else datetime.now(timezone.utc)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=timezone.utc)
    return max(0.0, (ref - ts).total_seconds())


def _fmt_idle(seconds: float | None) -> str:
    if seconds is None:
        return "low cache hit"
    if seconds >= 3600:
        return f"idle {seconds / 3600:.1f}h"
    if seconds >= 60:
        return f"idle {int(round(seconds / 60))}m"
    return f"idle {int(round(seconds))}s"


def decide_context(inp: ContextInputs) -> ContextDecision:
    """Choose keep / cold_reset / surgical_reset / isolate_subchat for a resumed stateful thread."""
    ctx = max(0, int(inp.context_tokens))
    seed = max(0, int(inp.seed_tokens))
    k = expected_calls(inp.mode, inp.task_tier)
    alpha = CACHE_READ_ALPHA
    beta = 1.25 if "claude" in (inp.lane or "").lower() else 1.0
    default_ttl = CLAUDE_TTL_SECONDS if "claude" in (inp.lane or "").lower() else DEFAULT_TTL_SECONDS
    ttl = inp.ttl_seconds if inp.ttl_seconds is not None else _env_float("RAT_CACHE_TTL_SECONDS", default_ttl)

    is_cold = (
        (inp.idle_seconds is not None and inp.idle_seconds > ttl)
        or (inp.cache_known and inp.health.cache_hit_pct < 20 and ctx >= MIN_CONTEXT_TOKENS)
    )
    topic_shift = inp.prompt_overlap < TOPIC_SHIFT_JACCARD or inp.health.syndrome == "topic_shift"
    reread = 0 if topic_shift else min(12_000, 2_500 * len(inp.active_files))
    if inp.has_working_set and reread > 0:
        reread = int(round(reread * 0.3))

    keep_cost = int(round((ctx + (k - 1) * alpha * ctx) if is_cold else (k * alpha * ctx)))
    reset_cost = int(round(beta * seed + (k - 1) * alpha * seed + reread))
    net_saving = keep_cost - reset_cost
    saving_ratio = (net_saving / keep_cost) if keep_cost > 0 else 0.0

    if not enabled():
        return ContextDecision("keep", keep_cost, reset_cost, net_saving, is_cold, "context policy disabled")

    if inp.hard_cap > 0 and ctx >= inp.hard_cap:
        act: Action = "cold_reset" if is_cold else "surgical_reset"
        save_note = f" · est -{net_saving // 1000}k tok" if net_saving >= 1000 else ""
        return ContextDecision(
            act, keep_cost, reset_cost, net_saving, is_cold,
            f"hit {inp.hard_cap // 1000}k cap ({ctx // 1000}k ctx){save_note}",
        )

    if ctx < MIN_CONTEXT_TOKENS:
        return ContextDecision("keep", keep_cost, reset_cost, net_saving, is_cold, "small context")

    if is_cold and ctx >= COLD_RESET_MIN_CTX and net_saving >= COLD_RESET_MIN_SAVING:
        return ContextDecision(
            "cold_reset", keep_cost, reset_cost, net_saving, True,
            f"cache cold ({_fmt_idle(inp.idle_seconds)}) · est -{net_saving // 1000}k tok",
        )

    if not is_cold and ctx >= ISOLATE_MIN_CTX and inp.prompt_overlap < TOPIC_SHIFT_JACCARD:
        return ContextDecision(
            "isolate_subchat", keep_cost, reset_cost, net_saving, False,
            f"topic shift at {ctx // 1000}k warm ctx · consider /sub",
        )

    if (
        not is_cold
        and inp.health.syndrome in SURGICAL_SYNDROMES
        and net_saving >= SURGICAL_RESET_MIN_SAVING
        and saving_ratio >= SURGICAL_RESET_MIN_RATIO
    ):
        return ContextDecision(
            "surgical_reset", keep_cost, reset_cost, net_saving, False,
            f"{inp.health.syndrome} at {ctx // 1000}k ctx · est -{net_saving // 1000}k tok",
        )

    return ContextDecision("keep", keep_cost, reset_cost, net_saving, is_cold, "warm cache cheaper to keep")


def build_working_set_seed(
    workdir: Path,
    files: tuple[str, ...],
    *,
    prompt: str = "",
    max_tokens: int = 2000,
) -> str:
    """Build a bounded symbol-outline digest of active files so a reset thread avoids re-reading whole files."""
    if not files or max_tokens <= 0:
        return ""
    try:
        root = workdir.resolve()
    except OSError:
        return ""
    prompt_words = set(_KW_RE.findall((prompt or "").lower()))
    max_chars = max_tokens * 4
    chunks: list[str] = []
    used = 0
    seen: set[str] = set()

    for rel in files[-5:]:
        norm = rel.strip()
        while norm.startswith("./"):  # only a "./" prefix: .github/ and .eslintrc.js keep their dot
            norm = norm[2:]
        if not norm or norm in seen:
            continue
        seen.add(norm)
        cand = (root / norm).resolve()
        try:
            cand.relative_to(root)
        except ValueError:
            continue
        if not cand.is_file():
            continue
        try:
            text = cand.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if not text.strip():
            continue
        lang = detect_language(cand)
        if lang == "python":
            body = _python_ast_outline(text, prompt_words, max_bodies=1)
        elif lang != "text":
            body = multilang_code_outline(text, lang, prompt_words, max_bodies=1)
        else:
            lines = text.splitlines()
            body = "\n".join(f"L{i + 1}: {ln}" for i, ln in enumerate(lines[:40]))
        block = f"--- Working File: {norm} ---\n{body}"
        if used + len(block) > max_chars:
            rem = max_chars - used
            if rem < 240:
                break
            block = block[:rem].rstrip() + "\n... [truncated]"
        chunks.append(block)
        used += len(block)
        if used >= max_chars:
            break

    if not chunks:
        return ""
    return "[WORKING SET DIGEST]\n" + "\n\n".join(chunks) + "\n[/WORKING SET DIGEST]"
