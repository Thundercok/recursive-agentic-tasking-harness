"""What the engine hands back: probed runtimes, routing decisions, turn and handoff outcomes."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from rat.adapters.base import AgentResult
from rat.flow import FlowResult
from rat.model_ladder import LadderOffer
from rat.permissions import parse_denials
from rat.verifier import CheckResult, VerificationReport


OLD_RED = "the check already failed before this turn"


@dataclass(frozen=True)
class RuntimeStatus:
    name: str
    available: bool
    binary: str | None
    healthy: bool
    note: str
    d7_rem: float | None = None
    h5_rem: float | None = None
    quota_source: Literal["exact", "estimated", "unlimited", "none"] = "none"
    quota_age_seconds: int | None = None
    quota_trust: str = "unknown"  # resource_policy.QuotaTrust: fresh | estimated | stale | unknown | unlimited


@dataclass(frozen=True)
class RouteDecision:
    agent: str
    reason: str
    runtimes: tuple[RuntimeStatus, ...]
    triaged_local: bool = False
    task_tier: str = ""  # resource_policy tier the route was made for: light | routine | complex
    policy_notes: tuple[str, ...] = ()  # lanes passed over and why, for the efficiency report


@dataclass(frozen=True)
class TurnOutcome:
    task_id: str
    result: AgentResult
    verdict: VerificationReport
    raw_path: Path
    response_text: str
    triaged_local: bool = False
    epistemic_label: Literal["verified", "low", ""] = ""
    epistemic_note: str = ""
    escalated_from: str | None = None
    ledger_added: int = 0
    worktree_path: Path | None = None
    worktree_branch: str | None = None
    check: CheckResult | None = None  # the project check RAT ran after this turn, if any
    rotated_from_tokens: int = 0  # >0: the resumed chat had this many tokens, so this turn started a fresh one
    context_action: str = ""  # context_controller action: keep | cold_reset | surgical_reset | isolate_subchat
    context_reason: str = ""  # human-readable explanation of context_action
    context_saved_tokens: int = 0  # estimated uncached-equivalent tokens saved by reset
    ladder_offer: LadderOffer | None = None  # model ladder: the climb the engine runs next (internal to the turn)
    model: str = ""  # the model the lane ran (empty: the lane's own default)
    effort: str = ""
    route_reason: str = ""  # why this lane was picked, from the router or the ladder
    start_tree: str = ""  # git snapshot from before this attempt
    turn_diff: str | None = None  # a retry's whole turn; None when result.diff already is that
    changed: bool = False  # files changed since the turn started, by this attempt or an earlier one
    # changed but no check result: none | off | "slow <seconds>" | cancelled | "not a build turn" | "<OLD_RED>: <test>"
    # | "<command> cannot run here: <why>"
    check_note: str = ""
    hook_failed: bool = False  # an on_turn_complete hook failed
    rule_hits: tuple[str, ...] = ()  # "path:line: message" for each added line that breaks a project rule
    rules_error: str = ""  # why .rat/rules.json could not be used
    flow: FlowResult | None = None  # how the whole user turn went through the graph (flow.py), set on its last attempt
    route_row: dict | None = None  # this attempt's row for routing.jsonl, until the turn ends (turn_flow)


@dataclass(frozen=True)
class HandoffOutcome:
    new_chat_id: str
    summary: str
    tokens_before: int
    tokens_after: int
    used_ollama: bool
    ledger_events_carried: int = 0


def denied_dicts(outcome: TurnOutcome) -> list[dict]:
    """Actions agy refused in this turn, as stored on the turn (for /allow)."""
    return [{"action": d.action, "target": d.target, "rules": d.rules} for d in parse_denials(outcome.result.stdout or "")]


def score_candidate(outcome: TurnOutcome) -> tuple[int, int, int, float]:
    """Race ranking: verified first, then clean exit, fewer unbacked claims, faster."""
    rank = {"verified": 2, "low": 1, "rejected": 0}.get(outcome.verdict.status, 0)
    return (
        rank,
        1 if outcome.result.exit_code == 0 else 0,
        -len(outcome.verdict.unsupported_claims),
        -outcome.result.wall_seconds,
    )
