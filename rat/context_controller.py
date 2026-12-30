"""Cache- and health-aware context lifecycle controller for stateful agent threads.

Replaces fixed-threshold context rotation with a marginal keep-vs-reset cost model priced in
uncached-equivalent tokens, using KV-cache warmth, expected tool-call fanout, and `ChatHealth`.
"""
from __future__ import annotations

import ast
import math
import os
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from rat.health import ChatHealth
from rat.lanes import canonical
from rat.order import is_rats_own, parse_order, was_offered
from rat.pricing import cache_multipliers
from rat.multilang_slicer import detect_language, multilang_code_outline
from rat.store import SessionTurn
from rat.token_diet_surgical import _python_ast_outline

Action = Literal["keep", "cold_reset", "surgical_reset", "isolate_subchat"]

_KW_RE = re.compile(r"\b[a-zA-Z_][a-zA-Z0-9_./-]{3,}\b")
_BM25_WORD_RE = re.compile(r"\w{2,}")
_CAMEL_RE = re.compile(r"([a-z0-9])([A-Z])")


def _bm25_tokens(text: str) -> list[str]:
    """Tokenize text for BM25, splitting camelCase and snake_case identifiers."""
    split = _CAMEL_RE.sub(r"\1 \2", unicodedata.normalize("NFC", text or "")).replace("_", " ")
    return [m.group(0).lower() for m in _BM25_WORD_RE.finditer(split)]


def rank_spans_bm25(
    query: str,
    spans: list[tuple[str, str]],
    *,
    k1: float = 1.5,
    b: float = 0.75,
) -> list[tuple[int, float]]:
    """Rank `(label, text)` spans against `query` with Okapi BM25. Returns `(index, score)` for positive hits."""
    q_terms = _bm25_tokens(query)
    if not q_terms or not spans:
        return []
    docs = [_bm25_tokens(f"{lbl} {txt}") for lbl, txt in spans]
    n_docs = len(docs)
    avgdl = sum(len(d) for d in docs) / max(1, n_docs)
    df: Counter[str] = Counter()
    for d in docs:
        for tok in set(d):
            df[tok] += 1
    scored: list[tuple[int, float]] = []
    for idx, toks in enumerate(docs):
        tf = Counter(toks)
        dl = len(toks) or 1
        score = 0.0
        for term in q_terms:
            freq = tf.get(term, 0)
            if freq == 0:
                continue
            n_q = df.get(term, 0)
            idf = math.log(1.0 + (n_docs - n_q + 0.5) / (n_q + 0.5))
            denom = freq + k1 * (1.0 - b + b * (dl / max(1.0, avgdl)))
            score += idf * ((freq * (k1 + 1.0)) / denom)
        if score > 0.0:
            scored.append((idx, score))
    scored.sort(key=lambda pair: pair[1], reverse=True)
    return scored


def _python_bm25_spans(text: str, prompt: str, *, max_spans: int = 2) -> list[str]:
    """Return top BM25-ranked Python function/method spans from `text`."""
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return []
    lines = text.splitlines()
    candidates: list[tuple[str, str]] = []
    ranges: list[tuple[int, int]] = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            e_ln = min(len(lines), int(getattr(node, "end_lineno", node.lineno) or node.lineno))
            seg = "\n".join(f"L{i}: {lines[i - 1]}" for i in range(node.lineno, e_ln + 1))
            candidates.append((node.name, seg))
            ranges.append((node.lineno, e_ln))
        elif isinstance(node, ast.ClassDef):
            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    se = min(len(lines), int(getattr(sub, "end_lineno", sub.lineno) or sub.lineno))
                    seg = "\n".join(f"L{i}: {lines[i - 1]}" for i in range(sub.lineno, se + 1))
                    candidates.append((f"{node.name}.{sub.name}", seg))
                    ranges.append((sub.lineno, se))
    hits = rank_spans_bm25(prompt, candidates)
    out: list[str] = []
    for idx, _ in hits[:max_spans]:
        out.append(candidates[idx][1])
    return out


def _text_bm25_spans(
    text: str,
    prompt: str,
    *,
    window: int = 20,
    step: int = 10,
    max_spans: int = 2,
) -> list[str]:
    """Return top BM25-ranked overlapping line windows from a non-Python file."""
    lines = text.splitlines()
    if not lines:
        return []
    candidates: list[tuple[str, str]] = []
    for start in range(0, len(lines), step):
        end = min(len(lines), start + window)
        seg = "\n".join(f"L{i + 1}: {lines[i]}" for i in range(start, end))
        candidates.append((f"L{start + 1}-{end}", seg))
        if end >= len(lines):
            break
    hits = rank_spans_bm25(prompt, candidates)
    return [candidates[idx][1] for idx, _ in hits[:max_spans]]

# Fallback cache prices for a model rat.pricing does not list (unknown): read 0.10x, write 1.25x on Claude lanes.
CACHE_READ_ALPHA = 0.10
CACHE_WRITE_BETA_CLAUDE = 1.25
DEFAULT_TTL_SECONDS = 300.0
CLAUDE_TTL_SECONDS = 3600.0  # measured: Claude resumes up to 60 min idle stay cheap (write share 3%)
MIN_CONTEXT_TOKENS = 20_000
TOPIC_GATE_MIN_CTX = 50_000
IDLE_GATE_MIN_CTX = 40_000
SHORT_FOLLOWUP_IDLE_GRACE_SECONDS = 900.0  # 15m grace so brief pauses don't interrupt short follow-ups
AUTO_RESET_MIN_CTX = 90_000
COLD_RESET_MIN_CTX = AUTO_RESET_MIN_CTX
SURGICAL_RESET_MIN_CTX = AUTO_RESET_MIN_CTX
COLD_RESET_MIN_SAVING = 15_000
SURGICAL_RESET_MIN_SAVING = 25_000
SURGICAL_RESET_MIN_RATIO = 0.40
ISOLATE_MIN_CTX = 40_000
TOPIC_CONTAINMENT_MIN = 0.15
SURGICAL_SYNDROMES = frozenset({"sludge", "thrashing", "bloat"})

_PATH_STEM_RE = re.compile(r"(?:^|[\s`'\"(\[,])([a-zA-Z0-9_.-]+(?:/[a-zA-Z0-9_.-]+)+|[a-zA-Z0-9_-]+\.[a-zA-Z0-9]{1,8})\b")
_DIFF_HEADER_RE = re.compile(r"^(?:diff --git a/\S+ b/(\S+)|\+\+\+ b/(\S+))", re.MULTILINE)
_CONTINUATION_HEAD_RE = re.compile(
    r"^\s*(?:now|also|next|then|and|but|instead|wait|actually|ok|okay|yes|yeah|no|nope|sure|"
    r"great|good|nice|thanks|thx|cool|looks|still|same|try|revert|undo|redo|rerun|re-run|"
    r"run|check|fix|add|remove|keep|make|do|go|continue|proceed|why|how|explain|what about|"
    r"can you also|one more|btw|oh|"
    r"ý\s+là|ýl\s+à|chưa|nhưng|mà|vậy|thế\s+thì|tiếp|làm\s+tiếp|thêm\s+nữa|còn|ngoài\s+ra|"
    r"đúng\s+rồi|sai\s+rồi|khoan|ơ|ủa|à)\b",
    re.IGNORECASE,
)
_ANAPHORA_RE = re.compile(
    r"\b(?:it|its|that|this|those|these|above|previous|earlier|same|"
    r"cái\s+này|cái\s+đó|chỗ\s+này|chỗ\s+đó|ở\s+trên|vừa\s+rồi|như\s+trên|nó)\b",
    re.IGNORECASE,
)
_STOP_WORDS = frozenset({
    "the", "and", "for", "with", "from", "that", "this", "those", "these", "what", "when", "where",
    "which", "while", "who", "whom", "whose", "why", "how", "can", "could", "should", "would",
    "will", "shall", "may", "might", "must", "have", "has", "had", "does", "did", "done", "doing",
    "been", "being", "are", "was", "were", "not", "now", "then", "than", "also", "just", "only",
    "very", "too", "more", "most", "some", "any", "all", "each", "every", "both", "few", "many",
    "much", "other", "another", "such", "same", "here", "there", "into", "onto", "upon", "about",
    "above", "below", "after", "before", "between", "through", "during", "without", "within",
    "under", "over", "again", "once", "still", "already", "really", "actually", "please", "thanks",
    "okay", "yeah", "sure", "good", "great", "nice", "cool", "look", "looks", "make", "made",
    "need", "needs", "want", "wants", "like", "know", "think", "feel", "seem", "seems", "help",
    "show", "tell", "give", "keep", "take", "turn", "use", "using", "used", "get", "got", "let",
    "put", "set", "run", "try", "fix", "add", "update", "check", "change", "edit", "read", "see",
    "find", "move", "open", "work", "works", "working", "code", "file", "files", "line", "lines",
    "part", "way", "thing", "stuff", "shit", "issue", "problem", "error", "bug", "test", "tests",
    "dont", "don", "didn", "cant", "won", "isn", "aren", "wasn", "weren", "wouldn", "shouldn",
    "couldn", "your", "you", "our", "out", "off", "one", "two", "new", "old", "way", "bit",
    "của", "cho", "với", "các", "những", "trong", "ngoài", "được", "không", "chưa", "rồi", "này",
    "đó", "vậy", "như", "thì", "mà", "còn", "đang", "sẽ", "đã", "tôi", "mình", "bạn", "anh",
    "em", "họ", "cái", "việc", "phần", "bên", "lại", "nữa", "luôn", "giúp", "xem", "thử",
})


@dataclass(frozen=True)
class TopicShiftSignal:
    shifted: bool
    score: float
    file_overlap: int
    reason: str


def _extract_file_stems(text: str) -> set[str]:
    """Lowercase basenames (without extension if >=3 chars) referenced in prose or paths."""
    stems: set[str] = set()
    for m in _PATH_STEM_RE.finditer(text or ""):
        raw = m.group(1).strip(".,:;()'\"`")
        base = raw.rsplit("/", 1)[-1].lower()
        if len(base) >= 3:
            stems.add(base)
            stem = base.rsplit(".", 1)[0]
            if len(stem) >= 3:
                stems.add(stem)
    return stems


def _diff_paths(diff: str) -> set[str]:
    """File basenames and stems touched in a unified diff."""
    stems: set[str] = set()
    if not diff:
        return stems
    for m in _DIFF_HEADER_RE.finditer(diff):
        fp = (m.group(1) or m.group(2) or "").strip()
        if not fp or fp == "/dev/null":
            continue
        base = fp.rsplit("/", 1)[-1].lower()
        if len(base) >= 3:
            stems.add(base)
            stem = base.rsplit(".", 1)[0]
            if len(stem) >= 3:
                stems.add(stem)
    return stems


def _topic_terms(text: str) -> set[str]:
    """Meaningful topic terms: camelCase/snake_case split, stop-word filtered, len >= 3."""
    return {tok for tok in _bm25_tokens(text) if len(tok) >= 3 and tok not in _STOP_WORDS}


def assess_topic_shift(
    prompt: str,
    recent_turns: list[SessionTurn],
    *,
    window: int = 3,
    min_prompt_terms: int = 4,
    threshold: float = TOPIC_CONTAINMENT_MIN,
) -> TopicShiftSignal:
    """Multi-signal topic continuity check comparing `prompt` to recent prompts, responses, and diffs."""
    if len(recent_turns) < 2:
        return TopicShiftSignal(False, 1.0, 0, "short chat")
    p_text = (prompt or "").strip()
    if was_offered(p_text, recent_turns[-1].response):
        return TopicShiftSignal(False, 1.0, 0, "offered option")
    if parse_order(p_text):
        return TopicShiftSignal(False, 1.0, 0, "go-on order")
    if is_rats_own(p_text):
        return TopicShiftSignal(False, 1.0, 0, "RAT's own prompt")
    p_terms = _topic_terms(p_text)
    if len(p_terms) < min_prompt_terms:
        return TopicShiftSignal(False, 1.0, 0, "short follow-up")

    win = recent_turns[-window:]
    corpus_parts: list[str] = []
    r_files: set[str] = set()
    for t in win:
        corpus_parts.append(t.prompt or "")
        if t.response:
            corpus_parts.append(t.response[:2000])
        if t.diff:
            r_files.update(_diff_paths(t.diff))
    corpus = "\n".join(corpus_parts)
    r_terms = _topic_terms(corpus)
    r_files.update(_extract_file_stems(corpus))
    for rf in r_files:
        r_terms.update(_topic_terms(rf))

    if len(r_terms) < 2 and not r_files:
        return TopicShiftSignal(False, 1.0, 0, "thin history")

    p_files = _extract_file_stems(p_text)
    file_overlap = len(p_files & r_files)
    if file_overlap > 0:
        return TopicShiftSignal(False, 1.0, file_overlap, "shared file")

    shared = p_terms & r_terms
    containment = len(shared) / max(1, len(p_terms))
    if containment >= threshold:
        return TopicShiftSignal(False, containment, 0, "shared terms")

    is_cont = bool(_CONTINUATION_HEAD_RE.match(p_text)) or (
        bool(_ANAPHORA_RE.search(p_text)) and len(p_terms) < 6
    )
    if is_cont and (len(p_terms) < 6 or len(shared) > 0):
        return TopicShiftSignal(False, containment, 0, "continuation cue")

    return TopicShiftSignal(True, containment, 0, f"{len(shared)}/{len(p_terms)} terms matched")


@dataclass(frozen=True)
class ContextInputs:
    lane: str
    mode: str                 # build | plan | ask | architect
    task_tier: str            # light | routine | complex
    context_tokens: int       # health.last_tokens
    seed_tokens: int          # estimated tokens of clean reset seed + working set
    idle_seconds: float | None
    health: ChatHealth
    topic_shift: bool         # assess_topic_shift(prompt, recent turns).shifted
    active_files: tuple[str, ...]
    hard_cap: int             # profile.rotate_tokens (0 = disabled)
    cache_known: bool = False
    has_working_set: bool = False
    ttl_seconds: float | None = None
    model: str = ""          # model slug; picks the cache prices (rat.pricing.cache_multipliers)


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


_DEFAULT_TURN_TOKEN_CAPS: dict[str, int] = {"light": 100_000, "routine": 400_000, "complex": 400_000}
_DEFAULT_TURN_MODEL_CALLS: dict[str, int] = {"light": 15, "routine": 40, "complex": 40}


def turn_seconds(mode: str, task_tier: str, base: float) -> float:
    """The wall time a turn gets: twice `base` for building, since 40 calls of about 11 s do not fit in 300 s."""
    small = (task_tier or "").strip().lower() == "light" or (mode or "build").strip().lower() in ("ask", "plan", "architect")
    return base if small else base * 2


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
        tok_default, calls_default = 120_000, 20
    else:
        tok_default = _DEFAULT_TURN_TOKEN_CAPS.get(t, _DEFAULT_TURN_TOKEN_CAPS["routine"])
        calls_default = _DEFAULT_TURN_MODEL_CALLS.get(t, _DEFAULT_TURN_MODEL_CALLS["routine"])
    return _env_opt_int("RAT_TURN_TOKEN_CAP", tok_default), _env_opt_int("RAT_MAX_MODEL_CALLS", calls_default)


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
    prices = cache_multipliers(inp.model)
    if prices is not None:
        alpha, beta = prices.read, prices.write_5m
    else:
        alpha = CACHE_READ_ALPHA
        beta = CACHE_WRITE_BETA_CLAUDE if "claude" in (inp.lane or "").lower() else 1.0
    default_ttl = CLAUDE_TTL_SECONDS if "claude" in (inp.lane or "").lower() else DEFAULT_TTL_SECONDS
    ttl = inp.ttl_seconds if inp.ttl_seconds is not None else _env_float("RAT_CACHE_TTL_SECONDS", default_ttl)

    is_cold = (
        (inp.idle_seconds is not None and inp.idle_seconds > ttl)
        or (inp.cache_known and inp.health.cache_hit_pct < 20 and ctx >= MIN_CONTEXT_TOKENS)
    )
    topic_shift = inp.topic_shift or inp.health.syndrome == "topic_shift"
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

    if not is_cold and ctx >= ISOLATE_MIN_CTX and inp.topic_shift:
        return ContextDecision(
            "isolate_subchat", keep_cost, reset_cost, net_saving, False,
            f"topic shift at {ctx // 1000}k warm ctx · consider /sub",
        )

    if (
        not is_cold
        and ctx >= SURGICAL_RESET_MIN_CTX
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
            ranked = _python_bm25_spans(text, prompt, max_spans=1) if prompt.strip() else []
            outline = _python_ast_outline(text, prompt_words, max_bodies=0 if ranked else 1)
            body = f"{outline}\n\n[Relevant Symbol Bodies]\n" + "\n\n".join(ranked) if ranked else outline
        elif lang != "text":
            ranked = _text_bm25_spans(text, prompt, max_spans=1) if prompt.strip() else []
            outline = multilang_code_outline(text, lang, prompt_words, max_bodies=0 if ranked else 1)
            body = f"{outline}\n\n[Relevant Spans]\n" + "\n\n".join(ranked) if ranked else outline
        else:
            ranked = _text_bm25_spans(text, prompt, max_spans=2) if prompt.strip() else []
            if ranked:
                body = "\n\n".join(ranked)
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
