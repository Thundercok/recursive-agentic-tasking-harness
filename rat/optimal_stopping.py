"""Calibrated optimal stopping thresholds fitted offline from logged runs.

Given historical per-tier `(completed, burn_tokens)` outcomes, finds the per-tier token cutoff `tau`
that minimizes expected cost when exceeding `tau` stops the cheap attempt and escalates:

    E[cost(tau)] = mean(min(burn, tau) + (C_esc if not (completed and burn <= tau) else 0))

where `C_esc = escalate_cost_ratio * median(burn of completed runs)`. A cutoff is only kept when
it strictly beats never stopping early (`tau = inf`) and has at least `min_samples` observations.
"""
from __future__ import annotations

import json
import statistics
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

from rat.jsonio import atomic_write_json

DEFAULT_ESCALATE_COST_RATIO = 4.0
DEFAULT_MIN_SAMPLES = 10
DEFAULT_BYPASS_FAIL_RATE = 0.60


def rung0_bypass_tiers(
    entries: Iterable,
    *,
    min_samples: int = DEFAULT_MIN_SAMPLES,
    fail_rate_min: float = DEFAULT_BYPASS_FAIL_RATE,
    cheap_models: frozenset[str] = frozenset({"haiku", "gemini-4-neon-low", "neon-low", "sonnet-low", "claude-sonnet-5-5-low"}),
) -> set[str]:
    """Tiers where logged rung-0 runs fail too often (RouteLLM-style bypass to avoid paying twice)."""
    counts: dict[str, list[bool]] = {}
    for entry in entries:
        completed = getattr(entry, "completed", None)
        if completed is None:
            continue
        model = (getattr(entry, "model", "") or "").strip().lower()
        if cheap_models and model and model not in cheap_models:
            continue
        if not model:
            continue
        tier = (getattr(entry, "task_tier", "") or "routine").strip().lower()
        counts.setdefault(tier, []).append(bool(completed))

    bypass: set[str] = set()
    for tier, oks in counts.items():
        if len(oks) < min_samples:
            continue
        fail_rate = (len(oks) - sum(oks)) / len(oks)
        if fail_rate >= fail_rate_min:
            bypass.add(tier)
    return bypass


@dataclass(frozen=True)
class StoppingPolicy:
    tier: str
    max_burn_tokens: int
    baseline_cost: float
    expected_cost: float
    expected_saving_ratio: float
    sample_count: int
    ok_rate: float


def _burn_from_entry(entry) -> int | None:
    """Best available token burn for one RunLogEntry (`billable_tokens` > `tokens` > `est_tokens`)."""
    for attr in ("billable_tokens", "tokens", "est_tokens"):
        val = getattr(entry, attr, None)
        if isinstance(val, int) and val > 0:
            return val
    return None


def fit_stopping_policies(
    entries: Iterable,
    *,
    escalate_cost_ratio: float = DEFAULT_ESCALATE_COST_RATIO,
    min_samples: int = DEFAULT_MIN_SAMPLES,
) -> dict[str, StoppingPolicy]:
    """Fit optimal per-tier stopping cutoffs from logged runs.

    Returns `{tier: StoppingPolicy}` only for tiers where stopping early strictly reduces
    expected cost vs. never stopping early.
    """
    grouped: dict[str, list[tuple[bool, int]]] = {}
    for entry in entries:
        completed = getattr(entry, "completed", None)
        if completed is None:
            continue
        burn = _burn_from_entry(entry)
        if burn is None:
            continue
        tier = (getattr(entry, "task_tier", "") or "routine").strip().lower()
        grouped.setdefault(tier, []).append((bool(completed), burn))

    policies: dict[str, StoppingPolicy] = {}
    for tier, rows in sorted(grouped.items()):
        n = len(rows)
        if n < min_samples:
            continue
        ok_burns = [b for ok, b in rows if ok]
        if not ok_burns:
            continue
        c_esc = max(1.0, float(escalate_cost_ratio) * float(statistics.median(ok_burns)))
        baseline = sum(b + (0.0 if ok else c_esc) for ok, b in rows) / n
        best_tau: int | None = None
        best_cost = baseline

        for tau in sorted({b for _, b in rows}):
            cost = sum(
                min(b, tau) + (0.0 if (ok and b <= tau) else c_esc)
                for ok, b in rows
            ) / n
            if cost < best_cost:
                best_cost = cost
                best_tau = tau

        if best_tau is None or baseline <= 0.0:
            continue
        saving_ratio = (baseline - best_cost) / baseline
        if saving_ratio <= 0.0:
            continue
        policies[tier] = StoppingPolicy(
            tier=tier,
            max_burn_tokens=best_tau,
            baseline_cost=round(baseline, 2),
            expected_cost=round(best_cost, 2),
            expected_saving_ratio=round(saving_ratio, 4),
            sample_count=n,
            ok_rate=round(len(ok_burns) / n, 4),
        )
    return policies


def should_stop_early(
    tier: str,
    burn_tokens: int,
    policies: dict[str, StoppingPolicy] | None,
) -> tuple[bool, str]:
    """Return `(stop, reason)` when `burn_tokens` reaches the fitted stopping cutoff for `tier`."""
    if not policies or burn_tokens <= 0:
        return False, ""
    pol = policies.get((tier or "routine").strip().lower())
    if pol is None or pol.max_burn_tokens <= 0 or pol.expected_saving_ratio <= 0.0:
        return False, ""
    if burn_tokens >= pol.max_burn_tokens:
        return True, (
            f"optimal stopping cutoff {pol.max_burn_tokens:,} tok reached "
            f"(~{burn_tokens:,} tok; est {pol.expected_saving_ratio:.0%} saving over n={pol.sample_count})"
        )
    return False, ""


def save_stopping_policies(path: Path, policies: dict[str, StoppingPolicy]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(path, {tier: asdict(pol) for tier, pol in sorted(policies.items())})
    return path


def load_stopping_policies(path: Path) -> dict[str, StoppingPolicy]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(raw, dict):
        return {}
    out: dict[str, StoppingPolicy] = {}
    for tier, item in raw.items():
        if not isinstance(item, dict):
            continue
        try:
            pol = StoppingPolicy(
                tier=str(item.get("tier") or tier),
                max_burn_tokens=int(item["max_burn_tokens"]),
                baseline_cost=float(item["baseline_cost"]),
                expected_cost=float(item["expected_cost"]),
                expected_saving_ratio=float(item["expected_saving_ratio"]),
                sample_count=int(item["sample_count"]),
                ok_rate=float(item["ok_rate"]),
            )
        except (KeyError, TypeError, ValueError):
            continue
        if pol.max_burn_tokens > 0 and pol.sample_count > 0:
            out[tier] = pol
    return out
