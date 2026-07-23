"""Learned routing: a contextual Thompson-sampling bandit over lanes, trained from turn outcomes.

Context is the task tier (light | routine | complex, from resource_policy). Each (tier, lane) arm keeps a Beta posterior on
"the turn succeeded" and a running mean of its token cost. A lane's score is a draw from that posterior minus
`cost_weight` x its mean cost, so a lane that succeeds as often but spends fewer tokens wins over time.

Reward for one turn: success = exit 0, not rejected by verification, project check not failed. If the user's next
prompt in the same chat is a correction (vitals.is_correction), that turn is counted again as a failure.
Cost = tokens / COST_REF_TOKENS, clipped to [0, 1] (provider-reported tokens; unknown counts are excluded from mean cost).

Old evidence is discounted on every update in its tier (`decay`), because quotas, models and CLIs change. Outcomes
are learned from every turn, pinned ones included (off-policy: the counts are biased toward lanes the user pins).

Modes (RAT_ROUTER, or `/router <mode>`; the environment wins):
- order: routing as before; nothing is learned.
- shadow (default): routing as before; outcomes are learned and the lane the bandit would pick is logged.
- learned: the bandit picks among the lanes the usual rules allow, once its tier has WARMUP observations.

State: `<state_dir>/router_bandit.json`. Pure Python, no processes.
"""
from __future__ import annotations

import json
import math
import os
import random
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Literal

from rat.jsonio import atomic_write_json, file_lock

Mode = Literal["order", "shadow", "learned"]
MODES: tuple[str, ...] = ("order", "shadow", "learned")
DEFAULT_MODE: Mode = "shadow"

# Untuned starting values. Change them from measured runs, not by guess.
COST_REF_TOKENS = 200_000   # a turn this size costs 1.0
DEFAULT_COST_WEIGHT = 0.3   # how much one unit of cost weighs against success probability
DEFAULT_DECAY = 0.98        # per-update forgetting of old evidence in the same tier
WARMUP = 5                  # observations in a tier before `learned` mode overrides the fixed order
_MAX_PENDING = 200          # chats remembered for the correction penalty
_PRIOR = 1.0                # Beta(1, 1)

_LOCK = threading.RLock()


def _env_float(name: str, default: float, lo: float, hi: float) -> float:
    try:
        val = float(os.environ.get(name, "").strip() or default)
    except ValueError:
        return default
    return min(hi, max(lo, val)) if math.isfinite(val) else default


def token_cost(tokens: int | None) -> float | None:
    """Token count to a cost in [0, 1], linear up to COST_REF_TOKENS; None, bool, or <= 0 is unknown (None)."""
    if isinstance(tokens, bool) or not isinstance(tokens, int) or tokens <= 0:
        return None
    return min(1.0, tokens / COST_REF_TOKENS)


@dataclass
class Arm:
    alpha: float = _PRIOR
    beta: float = _PRIOR
    n: float = 0.0          # discounted success/outcome observation count
    cost_n: float = 0.0     # discounted metered (known-cost) observation count
    cost_sum: float = 0.0   # discounted sum of known costs

    @property
    def mean_success(self) -> float:
        return self.alpha / (self.alpha + self.beta)

    @property
    def mean_cost(self) -> float:
        return self.cost_sum / self.cost_n if self.cost_n > 0 else 0.5  # unknown cost: middle of the scale

    def to_dict(self) -> dict:
        return {
            "a": round(self.alpha, 4),
            "b": round(self.beta, 4),
            "n": round(self.n, 4),
            "cn": round(self.cost_n, 4),
            "c": round(self.cost_sum, 4),
        }

    @staticmethod
    def from_dict(d: dict) -> "Arm":
        def num(key: str, default: float, lo: float) -> float:
            v = d.get(key, default)
            return float(v) if isinstance(v, (int, float)) and math.isfinite(v) and v >= lo else default
        n = num("n", 0.0, 0.0)
        cost_sum = num("c", 0.0, 0.0)
        cost_n = num("cn", n if cost_sum > 0 else 0.0, 0.0)
        return Arm(num("a", _PRIOR, _PRIOR * 0.5), num("b", _PRIOR, _PRIOR * 0.5), n, cost_n, cost_sum)


@dataclass(frozen=True)
class Pick:
    lane: str
    score: float
    reason: str


def _key(tier: str, lane: str) -> str:
    return f"{tier or 'routine'}|{lane}"


class LearnedRouter:
    """Bandit state in one JSON file. Each change reloads the file under its lock first, so a turn host and the
    shell (or two hosts) never undo each other's observations."""

    def __init__(self, path: Path, *, rng: random.Random | None = None) -> None:
        self.path = path
        self.rng = rng or random.Random()
        self.arms: dict[str, Arm] = {}
        self.pending: dict[str, dict] = {}
        self.stored_mode: str = ""
        self._load()

    # ── persistence ──────────────────────────────────────────────────────────

    def _load(self) -> None:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(data, dict):
            return
        arms = data.get("arms")
        if isinstance(arms, dict):
            fresh = {k: Arm.from_dict(v) for k, v in arms.items() if isinstance(k, str) and "|" in k and isinstance(v, dict)}
            for k, a in fresh.items():  # a reload keeps each Arm object: callers may hold one
                if k in self.arms:
                    vars(self.arms[k]).update(vars(a))
                    fresh[k] = self.arms[k]
            self.arms = fresh
        pend = data.get("pending")
        if isinstance(pend, dict):
            self.pending = {k: v for k, v in pend.items() if isinstance(v, dict) and isinstance(v.get("key"), str)}
        mode = data.get("mode")
        self.stored_mode = mode if mode in MODES else ""

    def save(self) -> None:
        with _LOCK:
            atomic_write_json(self.path, {
                "version": 1,
                "mode": self.stored_mode,
                "arms": {k: a.to_dict() for k, a in sorted(self.arms.items())},
                "pending": self.pending,
            })

    # ── mode ─────────────────────────────────────────────────────────────────

    def mode(self) -> Mode:
        env = os.environ.get("RAT_ROUTER", "").strip().lower()
        if env in MODES:
            return env  # type: ignore[return-value]
        return self.stored_mode if self.stored_mode in MODES else DEFAULT_MODE  # type: ignore[return-value]

    def set_mode(self, mode: str) -> None:
        if mode not in MODES:
            raise ValueError(f"unknown router mode `{mode}` (use {', '.join(MODES)})")
        with _LOCK, file_lock(self.path):
            self._load()
            self.stored_mode = mode
            self.save()

    # ── learning ─────────────────────────────────────────────────────────────

    def _decay_tier(self, tier: str, decay: float) -> None:
        prefix = f"{tier or 'routine'}|"
        for k, a in self.arms.items():
            if k.startswith(prefix):
                a.alpha = _PRIOR + (a.alpha - _PRIOR) * decay
                a.beta = _PRIOR + (a.beta - _PRIOR) * decay
                a.n *= decay
                a.cost_n *= decay
                a.cost_sum *= decay

    def observe(self, tier: str, lane: str, success: bool, tokens: int | None, *, chat_key: str = "", save: bool = True) -> None:
        """Learn from one finished turn. `chat_key` lets a later correction in the same chat count it as a failure."""
        if not lane:
            return
        decay = _env_float("RAT_BANDIT_DECAY", DEFAULT_DECAY, 0.5, 1.0)
        cost = token_cost(tokens)
        with _LOCK, file_lock(self.path):
            if save:
                self._load()
            self._decay_tier(tier, decay)
            k = _key(tier, lane)
            a = self.arms.setdefault(k, Arm())
            if success:
                a.alpha += 1.0
            else:
                a.beta += 1.0
            a.n += 1.0
            if cost is not None:
                a.cost_n += 1.0
                a.cost_sum += cost
            if chat_key:
                self.pending.pop(chat_key, None)
                self.pending[chat_key] = {"key": k, "success": bool(success)}
                while len(self.pending) > _MAX_PENDING:
                    self.pending.pop(next(iter(self.pending)))
            if save:
                self.save()

    def penalize_last(self, chat_key: str) -> bool:
        """The user corrected the last answer in this chat: turn its success into a failure. True if it changed."""
        with _LOCK, file_lock(self.path):
            self._load()
            last = self.pending.pop(chat_key, None)
            if not last:
                return False
            changed = False
            if last.get("success"):
                a = self.arms.get(last["key"])
                if a is not None and a.alpha - 1.0 >= _PRIOR * 0.5:
                    a.alpha -= 1.0
                    a.beta += 1.0
                    changed = True
            self.save()
            return changed

    def fit(self, rows: Iterable[tuple[str, str, bool, int | None]], *, reset: bool = True) -> int:
        """Warm start from history: rows of (tier, lane, success, tokens), oldest first. Returns rows used."""
        with _LOCK, file_lock(self.path):
            if reset:
                self.arms = {}
                self.pending = {}
            else:
                self._load()
            used = 0
            for tier, lane, ok, tok in rows:
                if not lane:
                    continue
                self.observe(tier or "routine", lane, ok, tok, save=False)
                used += 1
            self.save()
            return used

    def reset(self) -> None:
        with _LOCK:
            self.arms = {}
            self.pending = {}
            self.save()

    # ── choosing ─────────────────────────────────────────────────────────────

    def observations(self, tier: str) -> float:
        prefix = f"{tier or 'routine'}|"
        return sum(a.n for k, a in self.arms.items() if k.startswith(prefix))

    def pick(self, tier: str, candidates: list[str]) -> Pick | None:
        """Thompson-sample one lane from `candidates` (already filtered by availability, health and quota policy)."""
        if not candidates:
            return None
        weight = _env_float("RAT_BANDIT_COST", DEFAULT_COST_WEIGHT, 0.0, 5.0)
        best: Pick | None = None
        with _LOCK:
            for lane in candidates:
                a = self.arms.get(_key(tier, lane), Arm())
                theta = self.rng.betavariate(a.alpha, a.beta)
                score = theta - weight * a.mean_cost
                if best is None or score > best.score:
                    best = Pick(lane, score, f"learned: p(ok)~{a.mean_success:.0%} cost {a.mean_cost:.2f} n={a.n:.0f}")
        return best

    def stats(self) -> list[tuple[str, str, Arm]]:
        """(tier, lane, arm) for every arm, tier then lane order."""
        out = []
        for k, a in sorted(self.arms.items()):
            tier, _, lane = k.partition("|")
            out.append((tier, lane, a))
        return out


def rows_from_runlog(entries) -> list[tuple[str, str, bool, int | None]]:
    """Training rows from runlog.jsonl entries: one per call whose completion was recorded."""
    out: list[tuple[str, str, bool, int | None]] = []
    for e in entries:
        if e.completed is None or not e.agent:
            continue
        tok = e.tokens if isinstance(e.tokens, int) else e.est_tokens
        out.append((e.task_tier or "routine", e.agent, bool(e.completed), tok if isinstance(tok, int) else None))
    return out


def format_stats(router: LearnedRouter) -> str:
    lines = [f"router mode: {router.mode()}  (order · shadow · learned; RAT_ROUTER overrides)"]
    rows = router.stats()
    if not rows:
        lines.append("no outcomes learned yet")
        return "\n".join(lines)
    lines.append(f"{'tier':<8} {'lane':<12} {'p(ok)':>6} {'cost':>5} {'n':>6}")
    for tier, lane, a in rows:
        lines.append(f"{tier:<8} {lane:<12} {a.mean_success:>6.0%} {a.mean_cost:>5.2f} {a.n:>6.1f}")
    return "\n".join(lines)
