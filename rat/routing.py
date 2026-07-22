"""Pick the lane for one turn. A plain function of config, router and probed runtimes: no engine, no store, no probing."""
from __future__ import annotations

from rat.config import WakeupConfig
from rat.intent import classify_intent
from rat.lanes import canonical
from rat.learned_router import WARMUP, LearnedRouter
from rat.outcomes import RouteDecision, RuntimeStatus
from rat.resource_policy import classify_task, policy_enabled, skips_in_default_pass
from rat.turn_budget import env_on


def choose_agent(
    cfg: WakeupConfig,
    router: LearnedRouter,
    probed: tuple[RuntimeStatus, ...],
    prompt: str = "",
    preferred: str | None = None,
    local_only: bool = False,
    allow_local_triage: bool = True,
    sticky_lane: str | None = None,
) -> RouteDecision:
    """Pick the lane for one turn.

    Order of rules: pinned lane, --local, local-first triage, cheap cloud model for light questions when no local
    model runs, then among the healthy lanes (resource policy applied): the lane already holding this chat's
    conversation (sticky), the learned router in `learned` mode, else the first in `default_order`.
    """
    by_name = {r.name: r for r in probed}
    agy_avail = any((by_name.get(k) and by_name[k].available) for k in ("agy-claude", "agy-gemini"))

    if preferred:
        key = canonical(preferred)
        if key == "agy-cheap":
            if not agy_avail:
                raise RuntimeError("Agent `agy-cheap` requires `agy` on PATH.")
            return RouteDecision(agent="agy-cheap", reason="pinned (cheap low-effort model)", runtimes=probed)
        st = by_name.get(key)
        if st is None:
            raise ValueError(f"Unknown agent `{preferred}` (known: {', '.join(by_name)}, agy-cheap)")
        if not st.available:
            if st.note and st.note != "not installed":
                raise RuntimeError(f"Agent `{key}`: {st.note}.")
            raise RuntimeError(f"Agent `{key}` not found on PATH.")
        return RouteDecision(agent=key, reason=f"pinned ({st.note})", runtimes=probed)

    if local_only:
        st = by_name.get("ollama")
        if not st or not st.available:
            raise RuntimeError("`ollama` not found on PATH for --local.")
        return RouteDecision(agent="ollama", reason="forced --local (0 quota)", runtimes=probed, triaged_local=True)

    tier = classify_task(prompt).tier if prompt else "routine"
    # Local-first: short general questions go to Ollama (0 quota); the shell may escalate if confidence is low.
    if prompt and cfg.auto_triage and allow_local_triage and classify_intent(prompt) == "local":
        st = by_name.get("ollama")
        if st and st.available:
            return RouteDecision("ollama", "local-first: short general question", probed, triaged_local=True, task_tier=tier)
        # No local model: a light question still needs no premium model. agy-cheap runs a low-effort model.
        if env_on("RAT_CHEAP_LIGHT") and any(
            (by_name.get(k) and by_name[k].available and by_name[k].healthy) for k in ("agy-gemini", "agy-claude")
        ):
            return RouteDecision("agy-cheap", "light question, no local model: cheap model", probed, task_tier=tier)

    # First pass: healthy lanes, minus stale quota readings on light/routine work (resource policy). A passed-over
    # lane stays a fallback, so a stale reading never blocks a turn.
    notes: list[str] = []
    use_policy = policy_enabled()
    eligible: list[str] = []
    for name in cfg.default_order:
        st = by_name.get(name)
        if st and st.available and st.healthy:
            if use_policy and skips_in_default_pass(st.quota_trust, tier):
                notes.append(f"{name} passed over: quota reading stale ({st.quota_age_seconds or 0}s old)")
                continue
            eligible.append(name)
    if eligible:
        # The local model only competes for light work; repo tasks stay on tool-capable cloud lanes.
        arms = [n for n in eligible if n != "ollama" or tier == "light"]
        auto_pick = arms[0] if arms else eligible[0]
        sticky = canonical(sticky_lane) if sticky_lane else ""
        if (
            sticky
            and (sticky != "ollama" or tier == "light")
            and sticky != auto_pick
            and sticky in eligible
            and env_on("RAT_STICKY_ROUTING")
        ):
            # Resuming sends only the missed turns; moving lanes resends the history (up to history_chars).
            return RouteDecision(sticky, f"sticky: keeps the {sticky} conversation (no history resend)", probed,
                                 task_tier=tier, policy_notes=tuple(notes))
        mode = router.mode()
        if mode != "order" and len(arms) > 1:
            pick = router.pick(tier, arms)
            if pick is not None and mode == "learned" and router.observations(tier) >= WARMUP:
                return RouteDecision(pick.lane, pick.reason, probed, task_tier=tier, policy_notes=tuple(notes))
            if pick is not None:
                notes.append(f"learned router ({mode}) would pick {pick.lane}")
        if not arms and eligible[0] == "ollama":
            notes.append("ollama auto: no tool-capable lane available; text-only advice")
        st = by_name[auto_pick]
        return RouteDecision(agent=auto_pick, reason=f"auto ({st.note})", runtimes=probed, task_tier=tier, policy_notes=tuple(notes))

    fallback_candidates = [
        name for name in cfg.default_order
        if by_name.get(name) and by_name[name].available and (name != "ollama" or tier == "light")
    ]
    if not fallback_candidates:
        fallback_candidates = [name for name in cfg.default_order if by_name.get(name) and by_name[name].available]
    if fallback_candidates:
        name = fallback_candidates[0]
        if name == "ollama" and tier != "light":
            notes.append("ollama fallback: no tool-capable lane available; text-only advice")
        st = by_name[name]
        return RouteDecision(agent=name, reason=f"fallback ({st.note})", runtimes=probed, task_tier=tier, policy_notes=tuple(notes))

    install = ("Install one of `claude` (Claude Code), `agy` (Antigravity) or `ollama` (local models), or add its "
               "folder to PATH, then restart rat.")
    found = [r for r in probed if r.available and r.name not in cfg.default_order]
    if found:
        names = ", ".join(f"{r.name} ({r.note})" if r.note and r.note != "ready" else r.name for r in found)
        raise RuntimeError(f"No agent CLI that rat routes to by itself is on PATH; found {names}, which runs only "
                           f"when pinned (/agent <name>). {install}")
    raise RuntimeError(f"No agent CLI found on PATH. {install}")
