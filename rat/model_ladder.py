"""Model ladder: a pinned model is a ceiling, not a floor, and climbing past `ask_above` asks first.

Rungs (cheapest first): agy-gemini · gemini-4-neon-low, gemini-4-neon-medium, gemini-4-neon-high. Two profiles:

- big: each turn starts on the rung its task tier needs (light 0, routine 1, complex 2), up to the ceiling. A rung above
  `ask_above` waits for a yes; without one the turn runs on `ask_above`.
- small: every turn starts on rung 0. The small model may answer `ESCALATE: <reason>`; that, a failed check, an unsure
  answer or a hit turn cap becomes an offer to rerun the task one or more rungs up. Complex prompts ask before the turn.

Every rung gets a per-turn token cap and a model-call cap that the agy adapter enforces live; hitting it stops the run
and offers to continue on the same conversation.

Pure logic plus the per-chat settings file; no processes. Off unless /ladder (or RAT_LADDER=big|small) turns it on.
"""
from __future__ import annotations

import json
import os
import re
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Literal

from rat.intent import assess_local_confidence
from rat.jsonio import atomic_write_json
from rat.lanes import canonical

Profile = Literal["big", "small"]
OfferKind = Literal["escalate", "continue"]
TIERS: tuple[str, ...] = ("light", "routine", "complex")


@dataclass(frozen=True)
class Rung:
    lane: str
    model: str
    label: str


LADDER: tuple[Rung, ...] = (
    Rung("agy-gemini", "gemini-4-neon-low", "neon-low"),
    Rung("agy-gemini", "gemini-4-neon-medium", "neon-medium"),
    Rung("agy-gemini", "gemini-4-neon-high", "neon-high"),
)
LANE_LADDERS: dict[str, tuple[Rung, ...]] = {
    "agy-gemini": LADDER,
    "agy-claude": (
        Rung("agy-claude", "claude-sonnet-5-5-low", "sonnet-low"),
        Rung("agy-claude", "claude-sonnet-5-5-medium", "sonnet-medium"),
    ),
    "claude": (
        Rung("claude", "haiku", "haiku"),
        Rung("claude", "sonnet", "sonnet"),
        Rung("claude", "opus", "opus"),
    ),
}
TIER_RUNG: dict[str, int] = {"light": 0, "routine": 1, "complex": 2}
DEFAULT_CAPS: dict[str, int] = {"light": 20_000, "routine": 120_000, "complex": 300_000}
DEFAULT_MAX_MODEL_CALLS = 15
TOP = len(LADDER) - 1


def ladder_for_lane(lane: str | None) -> tuple[Rung, ...]:
    """The rung sequence for `lane` (canonicalized), defaulting to `LADDER` (`agy-gemini`)."""
    ln = canonical(lane) if lane else ""
    return LANE_LADDERS.get(ln, LADDER)


def rung_label(lane: str | None, idx: int) -> str:
    rungs = ladder_for_lane(lane)
    return rungs[max(0, min(len(rungs) - 1, int(idx)))].label


@dataclass(frozen=True)
class LadderSettings:
    enabled: bool = False
    profile: Profile = "big"
    ceiling: int = TOP
    ask_above: int = 1                      # rungs above this need a yes (default: anything above neon-medium)
    ask: bool = True                        # False: climb without asking
    always_tiers: tuple[str, ...] = ()      # tiers answered "always" in this chat
    caps: dict[str, int] = field(default_factory=lambda: dict(DEFAULT_CAPS))
    max_model_calls: int = DEFAULT_MAX_MODEL_CALLS
    grant_rung: int | None = None           # one-turn yes: the next primary turn may run on this rung


@dataclass(frozen=True)
class LadderPlan:
    tier: str
    rung: int                 # the rung this turn runs on
    ceiling: int
    lane: str
    model: str
    cap_tokens: int
    max_model_calls: int
    needs_ask: bool = False   # a higher rung (`offer_rung`) wants a yes before the turn
    offer_rung: int | None = None
    granted: bool = False     # ran on a one-turn yes
    reason: str = ""


@dataclass(frozen=True)
class LadderOffer:
    kind: OfferKind
    rung: int                 # rung to run on if the user says yes
    tier: str
    reason: str
    prompt: str               # what to send on yes
    from_label: str
    lane: str = ""

    @property
    def label(self) -> str:
        return rung_label(self.lane, self.rung)


def _clamp(i: int) -> int:
    return max(0, min(TOP, int(i)))


def rung_by_name(name: str, lane: str | None = None) -> int | None:
    """Rung index for a label (`neon-high`, `haiku`), a full model slug or a numeric index; None if not a rung."""
    s = (name or "").strip().lower()
    rungs = ladder_for_lane(lane)
    if s.isdigit() and int(s) < len(rungs):
        return int(s)
    for i, r in enumerate(rungs):
        if s in (r.label, r.model):
            return i
    return None


def pinned_ceiling(lane: str | None, model: str | None) -> tuple[bool, int | None]:
    """Whether a session pin leaves the ladder in charge, and the ceiling the pin sets.

    No pin: ladder on (`agy-gemini`), settings decide. A pinned lane with its own ladder (`agy-gemini`, `agy-claude`,
    `claude`) uses that lane's ladder. A pinned model on that ladder is the ceiling. Any other pin turns the ladder off."""
    ln = canonical(lane) if lane else ""
    md = (model or "").strip().lower()
    if ln and ln not in LANE_LADDERS:
        return False, None
    if md and md != "default":
        idx = rung_by_name(md, ln or None)
        if idx is None:
            return False, None
        return True, idx
    return True, None


def plan_turn(
    settings: LadderSettings,
    tier: str,
    lane: str | None = None,
    model: str | None = None,
    *,
    bypass_tiers: set[str] | frozenset[str] = frozenset(),
) -> LadderPlan | None:
    """The rung for one primary turn, or None when the ladder is off or the pin is outside it."""
    if not settings.enabled:
        return None
    applies, pin_ceiling = pinned_ceiling(lane, model)
    if not applies:
        return None
    rungs = ladder_for_lane(lane)
    top = len(rungs) - 1
    tier = tier if tier in TIER_RUNG else "routine"
    ceiling = max(0, min(top, min(settings.ceiling, pin_ceiling) if pin_ceiling is not None else settings.ceiling))
    target = min(TIER_RUNG[tier], ceiling)
    ask_above = max(0, min(top, int(settings.ask_above)))
    wants_ask = target > ask_above
    pre_ok = (not settings.ask) or tier in settings.always_tiers
    needs_ask = False
    offer: int | None = None
    granted = False
    if settings.grant_rung is not None:
        rung, granted, reason = min(max(0, min(top, int(settings.grant_rung))), ceiling), True, "approved for this turn"
    elif settings.profile == "small":
        if wants_ask and pre_ok:
            rung, reason = target, f"{tier}: allowed in this chat"
        elif tier in bypass_tiers and target > 0 and (not wants_ask or pre_ok):
            rung, reason = target, f"{tier}: learned bypass of rung 0"
        else:
            rung, reason = 0, "small profile: start on the cheap rung"
            if wants_ask:
                needs_ask, offer = True, target
    else:
        if wants_ask and not pre_ok:
            rung, needs_ask, offer, reason = ask_above, True, target, f"{tier}: {rungs[target].label} needs a yes"
        else:
            rung, reason = target, f"{tier} task"
    caps = settings.caps or DEFAULT_CAPS
    cap_tier = TIERS[min(rung, len(TIERS) - 1)] if granted else tier
    return LadderPlan(
        tier=tier, rung=rung, ceiling=ceiling, lane=rungs[rung].lane, model=rungs[rung].model,
        cap_tokens=int(caps.get(cap_tier, DEFAULT_CAPS.get(cap_tier, 120_000))),
        max_model_calls=max(1, int(settings.max_model_calls)),
        needs_ask=needs_ask, offer_rung=offer, granted=granted,
        reason=f"ladder {rungs[rung].label}: {reason}",
    )


# ── What the small model is told, and how its answer is read ────────────────

_ESCALATE_RE = re.compile(r"^\s*ESCALATE:\s*(.+?)\s*$", re.MULTILINE)
_SELF_VERIFY_RE = re.compile(r"^\s*SELF_VERIFY:\s*(\d{1,3})\s*(?:\|\s*(.+?))?\s*$", re.MULTILINE | re.IGNORECASE)
DEFAULT_SELF_VERIFY_MIN = 70


def _self_verify_min() -> int:
    raw = os.environ.get("RAT_SELF_VERIFY_MIN", "").strip()
    if not raw:
        return DEFAULT_SELF_VERIFY_MIN
    try:
        return max(0, min(100, int(raw)))
    except ValueError:
        return DEFAULT_SELF_VERIFY_MIN


def escalate_instruction(*, packed_evidence: bool = False) -> str:
    if packed_evidence:
        return (
            "[Model ladder] You run on a cheaper model with packed evidence above. Operate strictly on those spans: "
            "do not search the whole repo or read full files. If the packed evidence is insufficient, or the task "
            "needs multi-file edits or guessing, make no edits and reply with exactly one line: "
            "ESCALATE: <short reason>. Otherwise complete the task and end with one line: "
            "SELF_VERIFY: <0-100> | <short confidence note>."
        )
    return (
        "[Model ladder] You run on a cheaper model. If this task needs a stronger model (a change across many files, a "
        "bug you cannot pin down, or you would be guessing), make no edits and reply with exactly one line: "
        "ESCALATE: <short reason>. Otherwise do the task normally and end with one line: "
        "SELF_VERIFY: <0-100> | <short confidence note>."
    )


def self_verify_prompt(original: str, response: str, diff: str = "", *, diff_cap: int = 2_000) -> str:
    """Compact AutoMix-style black-box grading prompt for a separate self-verification call."""
    parts = [
        "Grade the draft answer below for correctness and completeness against the task.",
        "Reply with exactly one line: SELF_VERIFY: <0-100> | <short reason>",
        f"\nTask:\n{original.strip()}",
        f"\nDraft answer:\n{response.strip()}",
    ]
    if diff.strip():
        parts.append(f"\nDiff:\n```diff\n{diff.strip()[:diff_cap]}\n```")
    return "\n".join(parts)


def parse_self_verify(text: str) -> tuple[int, str] | None:
    """Parse `(score_0_100, note)` from a `SELF_VERIFY: <score> | <note>` line, or None if absent."""
    m = _SELF_VERIFY_RE.search(text or "")
    if not m:
        return None
    score = max(0, min(100, int(m.group(1))))
    note = (m.group(2) or "").strip()[:200]
    return score, note


def apply_stopping_cap(plan: LadderPlan, policies: dict | None) -> LadderPlan:
    """Tighten `plan.cap_tokens` using an offline-fitted optimal stopping policy (never raises the cap)."""
    if not policies:
        return plan
    pol = policies.get((plan.tier or "routine").strip().lower())
    if pol is None:
        return plan
    cap = getattr(pol, "max_burn_tokens", 0)
    saving = getattr(pol, "expected_saving_ratio", 0.0)
    if not isinstance(cap, int) or cap <= 0 or saving <= 0.0 or cap >= plan.cap_tokens:
        return plan
    return replace(
        plan,
        cap_tokens=cap,
        reason=f"{plan.reason} · stopping cap {cap:,} tok",
    )


def parse_escalate(text: str) -> str | None:
    m = _ESCALATE_RE.search(text or "")
    return m.group(1)[:200] if m else None


def escalation_reason(
    prompt: str,
    response: str,
    *,
    check_failed: bool = False,
    cap_hit: bool = False,
    self_verify_min: int | None = None,
) -> str | None:
    """Why this turn should be offered to a bigger rung, or None. Checked in order of how plain the signal is."""
    asked = parse_escalate(response)
    if asked:
        return f"model asked: {asked}"
    if cap_hit:
        return "hit the turn cap before finishing"
    if check_failed:
        return "project check still fails"
    sv = parse_self_verify(response)
    if sv is not None:
        score, note = sv
        threshold = _self_verify_min() if self_verify_min is None else max(0, min(100, int(self_verify_min)))
        if score < threshold:
            return f"self-verify {score}/100: {note}" if note else f"self-verify {score}/100 below {threshold}"
    label, why = assess_local_confidence(prompt, response)
    if label == "low" and why != "empty/too-short local output":
        return why
    return None


def escalation_prompt(original: str, from_label: str, reason: str, diff: str = "", diff_cap: int = 6_000) -> str:
    out = f"{original}\n\n[Escalated from {from_label}: {reason}]"
    if diff.strip():
        out += f"\nIts edits so far (keep, fix or revert them):\n```diff\n{diff.strip()[:diff_cap]}\n```"
    return out


CONTINUE_PROMPT = "Continue the same task from where you stopped. Do not redo finished steps."


def offer_after_turn(
    plan: LadderPlan, original_prompt: str, response: str, diff: str, *,
    check_failed: bool, cap_hit: bool, cap_detail: str = "",
    cache_warm: bool = False,
) -> LadderOffer | None:
    """The question to put to the user after a turn on `plan`, if any.

    When `cache_warm` is True, soft signals (low self-verify or regex uncertainty) are deferred so we do not
    break a warm prompt cache mid-thread; hard signals (`ESCALATE:`, cap hit, failed check) still escalate.
    """
    here = rung_label(plan.lane, plan.rung)
    if cap_hit and not parse_escalate(response):
        why = cap_detail or f"{plan.cap_tokens // 1000}k tok or {plan.max_model_calls} model calls"
        return LadderOffer("continue", plan.rung, plan.tier,
                           f"stopped at the turn cap ({why})",
                           CONTINUE_PROMPT, here, lane=plan.lane)
    if plan.rung >= plan.ceiling:
        return None
    reason = escalation_reason(original_prompt, response, check_failed=check_failed, cap_hit=cap_hit)
    if reason is None:
        return None
    is_hard = bool(parse_escalate(response)) or cap_hit or check_failed
    if cache_warm and not is_hard:
        return None
    up = max(plan.rung + 1, min(TIER_RUNG.get(plan.tier, 1), plan.ceiling))
    return LadderOffer("escalate", up, plan.tier, reason, escalation_prompt(original_prompt, here, reason, diff), here, lane=plan.lane)


# ── Per-chat settings file ───────────────────────────────────────────────────

def _file(store, project_dir: Path, chat_id: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
    return store._project_dir(project_dir) / f"{safe}.ladder.json"


def _env_default() -> LadderSettings:
    prof = os.environ.get("RAT_LADDER", "small").strip().lower()
    if prof in ("0", "off", "false", "no", ""):
        return LadderSettings()
    if prof in ("big", "small"):
        return LadderSettings(enabled=True, profile=prof)  # type: ignore[arg-type]
    if prof in ("1", "on", "true", "yes"):
        return LadderSettings(enabled=True, profile="small")
    return LadderSettings()


def load_ladder(store, project_dir: Path, chat_id: str = "default") -> LadderSettings:
    fp = _file(store, project_dir, chat_id)
    if not fp.is_file():
        return _env_default()
    try:
        d = json.loads(fp.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return _env_default()
    if not isinstance(d, dict):
        return _env_default()
    caps = dict(DEFAULT_CAPS)
    raw_caps = d.get("caps")
    if isinstance(raw_caps, dict):
        for t in TIERS:
            v = raw_caps.get(t)
            if isinstance(v, int) and v > 0:
                caps[t] = v
    grant = d.get("grant_rung")
    prof = d.get("profile")
    always = d.get("always_tiers")
    calls = d.get("max_model_calls")
    return LadderSettings(
        enabled=bool(d.get("enabled", False)),
        profile=prof if prof in ("big", "small") else "big",
        ceiling=_clamp(d["ceiling"]) if isinstance(d.get("ceiling"), int) else TOP,
        ask_above=_clamp(d["ask_above"]) if isinstance(d.get("ask_above"), int) else 1,
        ask=bool(d.get("ask", True)),
        always_tiers=tuple(t for t in always if t in TIERS) if isinstance(always, list) else (),
        caps=caps,
        max_model_calls=calls if isinstance(calls, int) and calls > 0 else DEFAULT_MAX_MODEL_CALLS,
        grant_rung=_clamp(grant) if isinstance(grant, int) else None,
    )


def save_ladder(store, project_dir: Path, chat_id: str, settings: LadderSettings) -> Path:
    fp = _file(store, project_dir, chat_id)
    fp.parent.mkdir(parents=True, exist_ok=True)
    d = asdict(settings)
    d["always_tiers"] = list(settings.always_tiers)
    atomic_write_json(fp, d)
    return fp


def clear_ladder(store, project_dir: Path, chat_id: str) -> None:
    _file(store, project_dir, chat_id).unlink(missing_ok=True)


def grant_once(store, project_dir: Path, chat_id: str, rung: int) -> None:
    save_ladder(store, project_dir, chat_id, replace(load_ladder(store, project_dir, chat_id), grant_rung=_clamp(rung)))


def allow_tier(store, project_dir: Path, chat_id: str, tier: str) -> None:
    cur = load_ladder(store, project_dir, chat_id)
    if tier in TIERS and tier not in cur.always_tiers:
        save_ladder(store, project_dir, chat_id, replace(cur, always_tiers=(*cur.always_tiers, tier)))


def take_grant(store, project_dir: Path, chat_id: str) -> LadderSettings:
    """Settings for this turn; a one-turn yes is used up by reading it."""
    cur = load_ladder(store, project_dir, chat_id)
    if cur.grant_rung is not None:
        save_ladder(store, project_dir, chat_id, replace(cur, grant_rung=None))
    return cur


def format_settings(s: LadderSettings) -> str:
    if not s.enabled:
        return "ladder off · /ladder big (pinned model = ceiling) · /ladder small (cheap first, asks to climb)"
    rungs = " → ".join(
        f"{r.label}{'*' if i == s.ceiling else ''}" for i, r in enumerate(LADDER) if i <= s.ceiling
    )
    ask = f"asks above {LADDER[s.ask_above].label}" if s.ask else "climbs without asking"
    caps = " · ".join(f"{t} {s.caps.get(t, 0) // 1000}k" for t in TIERS)
    always = f" · always ok: {', '.join(s.always_tiers)}" if s.always_tiers else ""
    return f"ladder {s.profile}: {rungs} · {ask} · turn caps {caps} · ≤{s.max_model_calls} model calls{always}"
