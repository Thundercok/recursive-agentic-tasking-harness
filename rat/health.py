"""5-signal Chat Health diagnostics, vitality scoring, and surgical recovery prescriptions."""
from __future__ import annotations

import re
from dataclasses import dataclass, field, replace
from typing import Literal

from rat.lanes import canonical
from rat.store import SessionTurn
from rat.vitals import estimate_tokens, is_correction
from rat.style import C_DANGER, C_MUTED, C_OK, C_RULE, C_WARN, RESET
from rat.ledger import DIFF_FILE_RE
from rat.model_ladder import CONTINUE_PROMPT
from rat.prompting import FIX_HEADS

ChatHealthLevel = Literal["ok", "drifting", "rot"]
Syndrome = Literal["healthy", "bloat", "sludge", "thrashing", "spinning", "topic_shift"]

_KW_RE = re.compile(r"\b[a-zA-Z_][a-zA-Z0-9_./-]{3,}\b")


VERDICTS = {
    "drifting": "Chat is getting long.", "rot": "Chat is too long.",
    "bloat": "Chat is carrying too much context.", "sludge": "Chat is full of old tool output.",
    "thrashing": "Edits are going in circles.", "spinning": "Chat is repeating itself.",
    "topic_shift": "Topic changed mid-chat.",
}


def _diff_lines(diff: str) -> dict[str, tuple[set[str], set[str]]]:
    """Per file: (added lines, removed lines), stripped, ignoring blank and trivial lines."""
    out: dict[str, tuple[set[str], set[str]]] = {}
    cur: tuple[set[str], set[str]] | None = None
    in_hunk = False
    for line in diff.splitlines():
        if line.startswith("diff --git "):
            in_hunk = False
        if line.startswith("@@"):
            in_hunk = True
            continue
        m = None if in_hunk else DIFF_FILE_RE.match(line)
        if m:
            fp = m.group(1).strip()
            cur = None if not fp or fp == "/dev/null" else out.setdefault(fp, (set(), set()))
            continue
        # Outside a hunk, +++/--- are file headers; inside one they are "++ x" / "-- x" lines.
        if cur is None or (not in_hunk and line.startswith(("+++", "---"))):
            continue
        body = line[1:].strip()
        if len(body) < 4:
            continue
        if line.startswith("+"):
            cur[0].add(body)
        elif line.startswith("-"):
            cur[1].add(body)
    return out


def _merge_repairs(turns: list[SessionTurn]) -> list[SessionTurn]:
    """The turns, with an attempt and what RAT sent by itself right after it (check fixes, the continue after the step
    cap) as one when the last of them passed: the attempt's prompt, the last verdict, the whole turn's diff. A chain
    that never passed stays as it is."""
    out: list[SessionTurn] = []
    start = 0
    for i, t in enumerate(turns):
        if i + 1 < len(turns) and turns[i + 1].prompt.startswith((*FIX_HEADS, CONTINUE_PROMPT)):
            continue
        chain, start = turns[start:i + 1], i + 1
        if len(chain) > 1 and t.verdict == "verified":
            diff = "\n".join(c.diff for c in chain if c.diff) if t.turn_diff is None else t.turn_diff
            chain = [replace(t, prompt=chain[0].prompt, diff=diff)]
        out += chain
    return out


def _thrash(window: list[SessionTurn], troubled: bool) -> tuple[str, int]:
    """Most-touched file that is really going in circles, and how many turns touched it; ("", 0) if none."""
    touches: dict[str, int] = {}
    removed: dict[str, set[str]] = {}
    reverted: set[str] = set()
    for t in window:
        for fp, (plus, minus) in _diff_lines(t.diff or "").items():
            touches[fp] = touches.get(fp, 0) + 1
            new, gone = plus - minus, minus - plus  # a line in both only moved
            back = new & removed.get(fp, set())
            # At least half of the new lines: a common line inside a larger edit comes back by chance.
            if back and 2 * len(back) >= len(new):
                reverted.add(fp)
            removed.setdefault(fp, set()).update(gone)
    real = {fp: c for fp, c in touches.items() if fp in reverted or troubled}
    if not real:
        return "", 0
    return max(real.items(), key=lambda kv: kv[1])


@dataclass(frozen=True)
class ChatHealth:
    level: ChatHealthLevel
    turns: int
    corrections: int
    recent_corrections: int
    verifier_flags: int
    last_tokens: int
    total_tokens: int
    token_cap: int
    remaining_tokens: int
    tokens_exact: bool
    reason: str
    score: int = 100
    syndrome: Syndrome = "healthy"
    burn_per_turn: int = 0
    est_turns_left: int | None = None
    signal_pct: int = 100
    cache_hit_pct: int = 0
    thrash_file: str = ""
    thrash_count: int = 0
    prescription: str = ""
    recommended_cmd: str = ""
    # Advanced vitals (see _advanced_vitals). Defaults mean "no data yet".
    prompt_mix: dict[str, int] = field(default_factory=dict)  # % of last prompt: user / history / radar
    check_pass_pct: int = -1  # project-check pass rate over recent turns; -1 when no check ran
    check_n: int = 0  # checks counted in that window
    fix_retries: int = 0  # check-fix retries in this chat
    cache_series: tuple[int, ...] = ()  # cache-hit % of recent turns, oldest first
    cache_trend: str = "flat"  # up / down / flat

    def verdict(self) -> str:
        """One plain sentence on the chat's state."""
        if self.level == "ok":
            return "Chat is fine."
        return VERDICTS.get(self.syndrome if self.syndrome != "healthy" else self.level, "Chat needs attention.")

    def detail_lines(self) -> str:
        """Plain-language extras for /doctor. Only lines with data are shown."""
        lines: list[str] = []
        if self.prompt_mix:
            m = self.prompt_mix
            lines.append(
                f"Last prompt: {m.get('user_request', 0)}% your request · "
                f"{m.get('context_history_state', 0)}% chat history · {m.get('radar', 0)}% repo map"
            )
        if self.check_n:
            passed = round(self.check_pass_pct * self.check_n / 100)
            retries = f" · {self.fix_retries} auto-fix {'retry' if self.fix_retries == 1 else 'retries'}" if self.fix_retries else ""
            lines.append(f"Checks: {passed} of {self.check_n} passed recently{retries}")
        if self.cache_series:
            word = {"up": "rising", "down": "falling", "flat": "steady"}[self.cache_trend]
            lines.append(f"Cache hits: {self.cache_series[0]}% → {self.cache_series[-1]}% ({word})")
        return "\n".join(lines)

    @property
    def on_track_pct(self) -> int:
        """The score without the context size: only the user's corrections, failed turns and edits going in circles.
        A chat can have plenty of room left and still be stuck."""
        pct = 100 - self.recent_corrections * 18 - self.verifier_flags * 15 - (15 if self.thrash_count >= 3 else 0)
        if self.syndrome in ("spinning", "thrashing"):
            pct = min(pct, {"rot": 39, "drifting": 74}.get(self.level, 100))
        return max(0, pct)

    @property
    def remaining_pct(self) -> float:
        return max(0.0, min(100.0, (self.remaining_tokens / max(1, self.token_cap)) * 100.0))

    def short_badge(self) -> str:
        glyph = {"ok": "●", "drifting": "◐", "rot": "✕"}[self.level]
        if not self.tokens_exact:  # size not reported by the agent: show no numbers
            fix_s = f" · fix {self.corrections}" if self.corrections > 0 else ""
            return f"{glyph} {self.level}{fix_s}" + (" · /handoff" if self.level == "rot" else "")
        rem_k = f"{self.remaining_tokens // 1000}k left"
        used_k = f"{self.last_tokens // 1000}k/{self.token_cap // 1000}k"
        fix_s = f" · fix {self.corrections}" if self.corrections > 0 else ""
        if self.level == "rot":
            return f"{glyph} {rem_k} ({used_k}){fix_s} · /handoff"
        if self.level == "drifting":
            return f"{glyph} {rem_k} ({used_k}){fix_s}"
        if self.last_tokens == 0:
            return f"{glyph} {self.token_cap // 1000}k cap"
        return f"{glyph} {rem_k} ({used_k}){fix_s}"

    def pulse_badge(self) -> str:
        """Compact, high-contrast vitality pulse + 5-cell fuel gauge for the bottom HUD."""
        c_ok = f"{C_OK}"
        c_warn = f"{C_WARN}"
        c_rot = f"{C_DANGER}"
        c_muted = f"{C_MUTED}"
        c_bar_bg = f"{C_RULE}"
        rst = f"{RESET}"
        cap_k = f"{self.token_cap // 1000}k"
        if self.turns == 0:
            return f"{c_ok}♥ 100%{rst} {c_muted}· {cap_k} cap{rst}"
        bar_col = c_rot if self.level == "rot" else (c_warn if self.level == "drifting" else c_ok)
        if self.tokens_exact:
            used_k = f"{self.last_tokens // 1000}k/{cap_k}"
            filled = max(0, min(5, round((self.last_tokens / max(1, self.token_cap)) * 5)))
            fuel = f"{bar_col}{'━' * filled}{c_bar_bg}{'─' * (5 - filled)}{rst}"
        else:  # size not reported by the agent
            used_k = "ctx ?"
            fuel = f"{c_bar_bg}{'─' * 5}{rst}"
        if self.level == "ok":
            rw = f" · ~{self.est_turns_left}t" if self.est_turns_left is not None else ""
            ca = f" · {self.cache_hit_pct}% cached" if self.cache_hit_pct >= 20 else ""
            ck = f" · chk {self.check_pass_pct}%" if self.check_n else ""
            return f"{c_ok}♥ {self.score}%{rst} {fuel} {c_muted}{used_k}{rw}{ca}{ck}{rst}"
        if self.level == "drifting":
            cmd = f" · {self.recommended_cmd}" if self.recommended_cmd else ""
            return f"{c_warn}◐ {self.score}% ({self.syndrome}){rst} {fuel} {c_warn}{used_k}{cmd}{rst}"
        cmd = f" · {self.recommended_cmd}" if self.recommended_cmd else " · /doctor"
        return f"{c_rot}✕ {self.score}% ({self.syndrome}){rst} {fuel} {c_rot}{used_k}{cmd}{rst}"


RESET_AGENTS = ("trim", "handoff")  # turns that start a fresh agent chat


def _since_reset(turns: list[SessionTurn]) -> list[SessionTurn]:
    """Turns in the current upstream thread (after /trim, /handoff, or a fresh thread reset)."""
    for i in range(len(turns) - 1, -1, -1):
        if turns[i].agent in RESET_AGENTS:
            return turns[i + 1:]
        if turns[i].fresh_thread:
            return turns[i:]
    return turns


def thread_cache_known(turns: list[SessionTurn], lane: str) -> bool:
    """Whether the current upstream thread has meaningful cache-hit evidence.

    A fresh single-call turn (Turn 1 or right after a reset) writes the KV cache and reads 0 cached tokens.
    Treating that `0` as a cold-cache miss causes the very next turn to `cold_reset` in an infinite loop.
    """
    want = canonical(lane) if lane else ""
    thread_turns = [
        t for t in _since_reset(turns)
        if not want or canonical(t.agent or "") == want
    ]
    sized = [t for t in thread_turns if t.context_tokens]
    if not sized:
        return False
    last = sized[-1]
    if last.cache_read_tokens is None:
        return False
    if last.cache_read_tokens > 0:
        return True
    return len(thread_turns) >= 2 and not last.fresh_thread


def _advanced_vitals(turns: list[SessionTurn]) -> dict:
    """Prompt mix of the last turn, check pass rate and retries, cache trend over recent turns."""
    out: dict = {}
    last = turns[-1] if turns else None
    if last and last.breakdown and last.breakdown.get("total", 0) > 0:
        tot = last.breakdown["total"]
        out["prompt_mix"] = {
            k: round(100 * last.breakdown.get(k, 0) / tot)
            for k in ("user_request", "context_history_state", "radar")
        }
    checks = [t.check_passed for t in turns[-8:] if t.check_passed is not None]
    if checks:
        out["check_n"] = len(checks)
        out["check_pass_pct"] = round(100 * sum(checks) / len(checks))
    out["fix_retries"] = sum(1 for t in turns if t.prompt.startswith(FIX_HEADS))
    series = tuple(
        min(100, round(100 * t.cache_read_tokens / t.context_tokens))
        for t in _since_reset(turns) if t.cache_read_tokens and t.context_tokens
    )[-4:]
    if series:
        out["cache_series"] = series
    if len(series) >= 2:
        half = len(series) // 2
        delta = sum(series[half:]) / len(series[half:]) - sum(series[:half]) / half
        out["cache_trend"] = "up" if delta > 5 else ("down" if delta < -5 else "flat")
    return out


def evaluate_chat_health(turns: list[SessionTurn], cap: int) -> ChatHealth:
    turns = [t for t in turns if not t.refused]  # an empty usage limit says nothing about the chat
    return replace(_evaluate_core(turns, cap), **_advanced_vitals(turns))


def _evaluate_core(turns: list[SessionTurn], cap: int) -> ChatHealth:
    n = len(turns)
    if n == 0:
        return ChatHealth("ok", 0, 0, 0, 0, 0, 0, cap, cap, True, "fresh chat", score=100, syndrome="healthy")

    # A check-fix retry is RAT's own prompt quoting the test log, not the user pushing back.
    def _corrects(t: SessionTurn) -> bool:
        return not t.prompt.startswith(FIX_HEADS) and is_correction(t.prompt)

    corrections = sum(1 for t in turns[1:] if _corrects(t))
    recent_corrections = sum(1 for t in turns[-4:] if _corrects(t)) if n > 1 else 0
    window = turns[-8:]
    # A check-fix retry follows its failed attempt, so the pair counts once (via the attempt), or not at all when the
    # retry passed.
    recent_failures = sum(
        1 for t in _merge_repairs(window)
        if t.verdict in ("cancelled", "rejected") and not t.prompt.startswith(FIX_HEADS)
    )
    verifier_flags = recent_failures  # unverified = rejected or cancelled; "low" no longer counts

    # Context size: only what an agent CLI reported, never a guess. A /trim or /handoff starts a fresh agent chat,
    # so sizes from before it no longer apply.
    ctx_turns = _since_reset(turns)
    ctx_vals = [t.context_tokens for t in ctx_turns if isinstance(t.context_tokens, int) and t.context_tokens > 0]
    tokens_exact = bool(ctx_vals)
    last_tokens = ctx_vals[-1] if ctx_vals else 0
    total_tokens = sum(ctx_vals)

    remaining = max(0, cap - last_tokens)
    used_ratio = last_tokens / max(1, cap)

    # Burn rate & runway (only from real sizes)
    burn_per_turn = 0
    if len(ctx_vals) >= 2:
        deltas = [max(0, ctx_vals[i] - ctx_vals[i - 1]) for i in range(1, len(ctx_vals))]
        recent_deltas = deltas[-4:]
        burn_per_turn = sum(recent_deltas) // max(1, len(recent_deltas))
    est_turns_left = (remaining // max(4_000, burn_per_turn)) if len(ctx_vals) >= 2 else None

    # Cache hit % of the last turn with a known size
    cache_hit_pct = 0
    last_sized = next((t for t in reversed(ctx_turns) if t.context_tokens), None)
    if last_sized is not None and last_sized.cache_read_tokens:
        cache_hit_pct = min(100, int(100 * last_sized.cache_read_tokens / last_sized.context_tokens))

    # Signal vs tool sludge
    dialogue_toks = sum(estimate_tokens(t.prompt) + estimate_tokens(t.response) for t in turns)
    signal_pct = min(100, int((dialogue_toks / max(1, last_tokens)) * 100)) if last_tokens > 0 else 100

    # File edit thrashing across last 4 turns. Touching the same file every turn is normal (notes, a file being
    # built up step by step), and so is replacing lines an earlier turn added; it only counts as going in circles when
    # a later turn brings back lines an earlier turn removed, or the user is correcting / turns are failing.
    thrash_file, thrash_count = _thrash(_merge_repairs(turns[-4:]), recent_corrections >= 1 or recent_failures >= 1)

    # Topic shift check: compare the latest turn against the immediately preceding window
    # (instead of turns[:2] vs turns[-2:], which false-positives on natural task progression).
    topic_shifted = False
    if n >= 6 and last_tokens >= 85_000:
        from rat.context_controller import assess_topic_shift

        prev_win = turns[-5:-1]
        if len(prev_win) >= 2:
            topic_shifted = assess_topic_shift(turns[-1].prompt or "", prev_win, window=4).shifted

    # Score (0..100)
    penalty = min(65, int(used_ratio * 65))
    penalty += recent_corrections * 18 + recent_failures * 15
    if thrash_count >= 3:
        penalty += 15
    if n >= 4 and last_tokens >= 95_000 and signal_pct < 15:
        penalty += 15
    if topic_shifted:
        penalty += 10
    score = max(0, min(100, 100 - penalty))

    # Classify rot / drifting / ok + primary syndrome + prescription
    rot_reasons: list[str] = []
    syndrome: Syndrome = "healthy"
    rec_cmd = ""
    prescription = ""

    if recent_corrections >= 2 or (recent_corrections >= 1 and recent_failures >= 1) or recent_failures >= 2 or corrections >= 4:
        rot_reasons.append(
            f"{recent_corrections} correction{'' if recent_corrections == 1 else 's'} / "
            f"{recent_failures} failure{'' if recent_failures == 1 else 's'} recently"
        )
        syndrome = "spinning"
        rec_cmd = "/rewind 1"
        prescription = "Run /rewind 1 to undo the bad turn"
    if thrash_count >= 3 and (recent_corrections >= 1 or recent_failures >= 1 or thrash_count >= 4):
        rot_reasons.append(f"thrashing {thrash_file} {thrash_count}x")
        if syndrome == "healthy":
            syndrome = "thrashing"
            rec_cmd = "/rewind 1"
            prescription = f"Repeatedly editing {thrash_file} — run /rewind 1 to undo the last turns"
    if used_ratio >= 0.85:
        rot_reasons.append(f"near {cap // 1000}k cap ({last_tokens // 1000}k ctx)")
        if syndrome == "healthy":
            syndrome = "bloat"
            rec_cmd = "/handoff"
            prescription = "Run /handoff (or /trim in-place) to reset context"
    if n >= 4 and last_tokens >= 125_000 and signal_pct < 12:
        rot_reasons.append(f"only {signal_pct}% dialogue signal (tool sludge)")
        if syndrome == "healthy":
            syndrome = "sludge"
            rec_cmd = "/trim"
            prescription = "Run /trim to drop hidden tool sludge in-place (0 quota)"
    if verifier_flags >= 3:
        rot_reasons.append(f"{verifier_flags} unverified turns")

    if rot_reasons:
        return ChatHealth(
            "rot", n, corrections, recent_corrections, verifier_flags, last_tokens, total_tokens,
            cap, remaining, tokens_exact, "; ".join(rot_reasons),
            score=min(score, 39), syndrome=syndrome, burn_per_turn=burn_per_turn,
            est_turns_left=est_turns_left, signal_pct=signal_pct, cache_hit_pct=cache_hit_pct,
            thrash_file=thrash_file, thrash_count=thrash_count,
            prescription=prescription or "Run /doctor for guided recovery",
            recommended_cmd=rec_cmd or "/rewind 1",
        )

    warn: list[str] = []
    if n >= 4 and last_tokens >= 95_000 and signal_pct < 15:
        warn.append(f"low signal ({signal_pct}%)")
        syndrome, rec_cmd = "sludge", "/trim"
        prescription = "Run /trim to clear tool sludge in-place"
    if used_ratio >= 0.65:
        warn.append(f"{int(used_ratio * 100)}% of {cap // 1000}k cap")
        if syndrome == "healthy":
            syndrome, rec_cmd = "bloat", "/handoff"
            prescription = "Consider /trim or /handoff soon"
    if thrash_count == 3:
        warn.append(f"editing {thrash_file} 3x")
        if syndrome == "healthy":
            syndrome, rec_cmd = "thrashing", "/rewind 1"
            prescription = f"Editing {thrash_file} repeatedly — run /rewind 1 to undo the last turn"
    if topic_shifted:
        warn.append("topic shifted")
        if syndrome == "healthy":
            syndrome, rec_cmd = "topic_shift", "/sub"
            prescription = "New topic detected — /sub for a tangent, or /new to reset"
    if corrections >= 2 or n >= 12 or verifier_flags >= 1:
        if corrections >= 2:
            warn.append(f"{corrections} corrections")
        if n >= 12:
            warn.append(f"{n} turns")
        if verifier_flags >= 1:
            warn.append(f"{verifier_flags} unverified turn")

    if warn:
        return ChatHealth(
            "drifting", n, corrections, recent_corrections, verifier_flags, last_tokens, total_tokens,
            cap, remaining, tokens_exact, "; ".join(warn),
            score=min(score, 74), syndrome=syndrome, burn_per_turn=burn_per_turn,
            est_turns_left=est_turns_left, signal_pct=signal_pct, cache_hit_pct=cache_hit_pct,
            thrash_file=thrash_file, thrash_count=thrash_count,
            prescription=prescription, recommended_cmd=rec_cmd,
        )

    return ChatHealth(
        "ok", n, corrections, recent_corrections, verifier_flags, last_tokens, total_tokens,
        cap, remaining, tokens_exact, "healthy",
        score=max(score, 75), syndrome="healthy", burn_per_turn=burn_per_turn,
        est_turns_left=est_turns_left, signal_pct=signal_pct, cache_hit_pct=cache_hit_pct,
        thrash_file=thrash_file, thrash_count=thrash_count,
    )
