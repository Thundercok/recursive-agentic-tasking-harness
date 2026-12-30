"""Model ladder: start cheap, climb silently on a hard signal, never ask.

Rungs (cheapest first) per lane: claude haiku, sonnet, opus; agy-gemini neon-low, neon-medium, neon-high; agy-claude
sonnet-low, sonnet-medium. Two profiles:

- big: each turn starts on the rung its task tier needs (light 0, routine 1, complex 2), up to the ceiling.
- small: every turn starts on rung 0 (complex tasks on their rung). The cheap model may answer `ESCALATE: <reason>`;
  that, a failed run or a failed project check reruns the task one rung up inside the same turn, with a one-line
  notice. One climb per task. The rung it reached is kept for the chat until the topic changes.

A pinned model overrides both: every turn runs on it, and nothing climbs. The cheap rung is for unpinned chats.

The ceiling (default: rung 1, sonnet) is the only limit; a signal at the ceiling becomes a notice, not a question.
Every rung gets a per-turn token cap and a model-call cap that the adapters enforce live.

Pure logic plus the per-chat settings file; no processes. Off unless /ladder (or RAT_LADDER=big|small) turns it on.
"""
from __future__ import annotations

import json
import os
import re
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Literal

from rat.jsonio import atomic_write_json
from rat.lanes import canonical

Profile = Literal["big", "small"]
OfferKind = Literal["escalate", "at_ceiling"]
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
DEFAULT_CAPS: dict[str, int] = {"light": 80_000, "routine": 300_000, "complex": 300_000}
# The caps stop runaways, not work. A size guessed from words says little about the calls a task takes: before there were
# caps, 5% of Claude's turns took more than 16 and 1% more than 32, "routine" as often as "complex".
DEFAULT_MODEL_CALLS: dict[str, int] = {"light": 15, "routine": 40, "complex": 40}
# What chats saved with older defaults hold without the user having chosen it
OLD_MAX_MODEL_CALLS = 15
OLD_LIGHT_CAP = 20_000
OLD_ROUTINE_CAP = 120_000
DEFAULT_CEILING = 1  # sonnet / neon-medium / sonnet-medium: opus-class rungs only when the chat raises the ceiling
TOP = max(len(r) for r in LANE_LADDERS.values()) - 1
ESCALATED_MARK = "[Escalated from "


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
    ceiling: int = DEFAULT_CEILING
    caps: dict[str, int] = field(default_factory=lambda: dict(DEFAULT_CAPS))
    max_model_calls: int | None = None      # None: by tier (DEFAULT_MODEL_CALLS)
    kept_rung: int | None = None            # the rung an earlier climb reached; the chat's floor until the topic changes


@dataclass(frozen=True)
class LadderPlan:
    tier: str
    rung: int                 # the rung this turn runs on
    ceiling: int
    lane: str
    model: str
    cap_tokens: int
    max_model_calls: int
    reason: str = ""


@dataclass(frozen=True)
class LadderOffer:
    kind: OfferKind
    rung: int                 # rung to rerun on (the current rung for at_ceiling)
    tier: str
    reason: str
    prompt: str               # what to rerun with ("" for at_ceiling)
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


def pinned_rung(lane: str | None, model: str | None) -> tuple[bool, int | None]:
    """Whether a session pin leaves the ladder in charge, and the rung it pins.

    No pin: ladder on (`agy-gemini`), settings decide. A pinned lane with its own ladder (`agy-gemini`, `agy-claude`,
    `claude`) uses that lane's ladder. A pinned model on that ladder is the rung. Any other pin turns the ladder off."""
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
    climbed: bool = False,
) -> LadderPlan | None:
    """The rung for one turn, or None when the ladder is off or the pin is outside it. Never asks.

    big: the tier's rung. small: rung 0, except complex tasks and learned bypass tiers, which start on their rung.
    A task that `climbed` stays on the rung it reached: it is a big task, but it climbs only once.
    A rung kept from an earlier climb in this chat is the floor. Everything stops at the ceiling.
    A pinned model is the rung and the ceiling: the user chose it, so neither the profile nor the ceiling moves it."""
    if not settings.enabled:
        return None
    applies, pin = pinned_rung(lane, model)
    if not applies:
        return None
    rungs = ladder_for_lane(lane)
    top = len(rungs) - 1
    tier = tier if tier in TIER_RUNG else "routine"
    ceiling = max(0, min(top, settings.ceiling if pin is None else pin))
    target = min(TIER_RUNG[tier], ceiling)
    if pin is not None:
        rung, reason = ceiling, "pinned model"
    elif climbed and settings.kept_rung is not None:
        rung, reason = min(int(settings.kept_rung), ceiling), "kept after climbing in this chat"
    elif settings.profile == "small" and tier != "complex" and tier not in bypass_tiers:
        rung, reason = 0, "small profile: start on the cheap rung"
    elif settings.profile == "small" and tier != "complex":
        rung, reason = target, f"{tier}: learned bypass of rung 0"
    else:
        rung, reason = target, f"{tier} task"
    kept = settings.kept_rung
    if kept is not None and min(int(kept), ceiling) > rung:
        rung, reason = min(int(kept), ceiling), "kept after climbing in this chat"
    caps = settings.caps or DEFAULT_CAPS
    rung_tier = TIERS[min(rung, len(TIERS) - 1)]
    cap = max(int(caps.get(t, DEFAULT_CAPS[t])) for t in (tier, rung_tier))
    return LadderPlan(
        tier=tier, rung=rung, ceiling=ceiling, lane=rungs[rung].lane, model=rungs[rung].model,
        cap_tokens=cap, max_model_calls=settings.max_model_calls or DEFAULT_MODEL_CALLS[tier],
        reason=f"ladder {rungs[rung].label}: {reason}",
    )


# ── What the small model is told, and how its answer is read ────────────────

_ESCALATE_RE = re.compile(r"^\s*ESCALATE:\s*(.+?)\s*$", re.MULTILINE)


def escalate_instruction() -> str:
    return (
        "[Model ladder] You run on a cheaper model. Read files and run commands as you need. If this task needs a "
        "stronger model (a change across many files, a bug you cannot pin down, or you would be guessing), make no "
        "edits and reply with exactly one line: ESCALATE: <short reason>."
    )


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


def escalation_reason(response: str, *, check_failed: bool = False, failed: bool = False) -> str | None:
    """Why this turn should rerun one rung up, or None. Only hard signals: the model asked, the run failed, or the
    project check failed. Self-grades and wording guesses cost a rerun for nothing, so they are not signals."""
    asked = parse_escalate(response)
    if asked:
        return f"model asked: {asked}"
    if check_failed:
        return "project check still fails"
    if failed:
        return "the run failed"
    return None


def escalation_prompt(original: str, from_label: str, reason: str, diff: str = "", diff_cap: int = 6_000) -> str:
    out = f"{original}\n\n{ESCALATED_MARK}{from_label}: {reason}]"
    if diff.strip():
        out += f"\nIts edits so far (keep, fix or revert them):\n```diff\n{diff.strip()[:diff_cap]}\n```"
    return out


def is_escalated(prompt: str) -> bool:
    return ESCALATED_MARK in (prompt or "")


CONTINUE_PROMPT = "Continue the same task from where you stopped. Do not redo finished steps."


def offer_after_turn(
    plan: LadderPlan, original_prompt: str, response: str, diff: str, *,
    check_failed: bool, failed: bool = False,
) -> LadderOffer | None:
    """What the engine does after a turn on `plan`: climb one rung, note that the ceiling stopped a climb, or nothing.

    A turn cut off at its cap is not a signal: the engine continues it on the same thread. A task climbs once."""
    if is_escalated(original_prompt):
        return None
    reason = escalation_reason(response, check_failed=check_failed, failed=failed)
    if reason is None:
        return None
    here = rung_label(plan.lane, plan.rung)
    if plan.rung >= plan.ceiling:
        return LadderOffer("at_ceiling", plan.rung, plan.tier, reason, "", here, lane=plan.lane)
    up = plan.rung + 1
    return LadderOffer("escalate", up, plan.tier, reason, escalation_prompt(original_prompt, here, reason, diff), here,
                       lane=plan.lane)


# ── Per-chat settings file ───────────────────────────────────────────────────

def _file(store, project_dir: Path, chat_id: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
    return store._project_dir(project_dir) / f"{safe}.ladder.json"


def _env_default() -> LadderSettings:
    prof = os.environ.get("RAT_LADDER", "big").strip().lower()
    if prof in ("0", "off", "false", "no", ""):
        return LadderSettings()
    if prof in ("big", "small"):
        return LadderSettings(enabled=True, profile=prof)  # type: ignore[arg-type]
    if prof in ("1", "on", "true", "yes"):
        return LadderSettings(enabled=True, profile="big")
    return LadderSettings()


def load_ladder(store, project_dir: Path, chat_id: str = "default") -> LadderSettings:
    """The chat's settings. A file from the asking ladder (it has `ask`) keeps its cost line: the rung that used to
    need a yes (`ask_above`) becomes the ceiling, since nothing asks any more."""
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
            if isinstance(v, int) and v > 0 and (t, v) not in (("light", OLD_LIGHT_CAP), ("routine", OLD_ROUTINE_CAP)):
                caps[t] = v
    prof = d.get("profile")
    calls = d.get("max_model_calls")
    kept = d.get("kept_rung")
    ceiling = _clamp(d["ceiling"]) if isinstance(d.get("ceiling"), int) else DEFAULT_CEILING
    if d.get("ask", False) is True and isinstance(d.get("ask_above"), int):
        ceiling = min(ceiling, _clamp(d["ask_above"]))
    return LadderSettings(
        enabled=bool(d.get("enabled", False)),
        profile=prof if prof in ("big", "small") else "big",
        ceiling=ceiling,
        caps=caps,
        max_model_calls=calls if isinstance(calls, int) and calls > 0 and calls != OLD_MAX_MODEL_CALLS else None,
        kept_rung=_clamp(kept) if isinstance(kept, int) else None,
    )


def save_ladder(store, project_dir: Path, chat_id: str, settings: LadderSettings) -> Path:
    fp = _file(store, project_dir, chat_id)
    fp.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(fp, asdict(settings))
    return fp


def clear_ladder(store, project_dir: Path, chat_id: str) -> None:
    _file(store, project_dir, chat_id).unlink(missing_ok=True)


def keep_rung(store, project_dir: Path, chat_id: str, rung: int) -> None:
    """After a climb: later turns in this chat start on `rung` until the topic changes."""
    cur = load_ladder(store, project_dir, chat_id)
    if cur.kept_rung != _clamp(rung):
        save_ladder(store, project_dir, chat_id, replace(cur, kept_rung=_clamp(rung)))


def forget_rung(store, project_dir: Path, chat_id: str) -> None:
    cur = load_ladder(store, project_dir, chat_id)
    if cur.kept_rung is not None:
        save_ladder(store, project_dir, chat_id, replace(cur, kept_rung=None))


def format_settings(s: LadderSettings, lane: str | None = None, model: str | None = None) -> str:
    if not s.enabled:
        return "ladder off · /ladder big (each task on its tier's rung) · /ladder small (cheap first, climbs on its own)"
    rungs = ladder_for_lane(lane)
    pin = pinned_rung(lane, model)[1]
    shown = " → ".join(f"{r.label}{'*' if i == s.ceiling else ''}" for i, r in enumerate(rungs) if i <= s.ceiling)
    caps = " · ".join(f"{t} {s.caps.get(t, 0) // 1000}k" for t in TIERS)
    kept = f" · kept on {rung_label(lane, s.kept_rung)}" if s.kept_rung is not None and pin is None else ""
    shown = f"{shown} · climbs without asking" if pin is None else f"{rungs[pin].label} (pinned)"
    calls = s.max_model_calls or "/".join(str(DEFAULT_MODEL_CALLS[t]) for t in TIERS)
    return f"ladder {s.profile}: {shown} · turn caps {caps} · ≤{calls} model calls{kept}"
