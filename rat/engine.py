"""The headless engine behind the shell and the CLI: route a prompt to an agent, run the turn, record it.

Kept here: routing (`choose_agent`) and turn execution. Pieces with no engine state live in their own modules:
intent.py (local vs repo), prompting.py (what a turn sends), probe.py (installed CLIs and quota), handoff.py
(/trim, /handoff), outcomes.py (the result types).
"""
from __future__ import annotations

import json
import os
import shutil
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Literal

from rat import envfile, github_ctx, handoff, probe
from rat.adapters import AgyAdapter, adapter_class, get_adapter
from rat.adapters.base import Budget
from rat.budget_guard import BudgetExceededError, evaluate_chat_budget
from rat.config import WakeupConfig, load_config
from rat.context_controller import (
    ContextDecision,
    ContextInputs,
    build_working_set_seed,
    decide_context,
    default_turn_caps,
    idle_seconds_for_lane,
    prompt_overlap_score,
)
from rat.health import ChatHealth, evaluate_chat_health
from rat.hooks import run_hooks
from rat.intent import assess_local_confidence, classify_intent
from rat.learned_router import WARMUP, LearnedRouter
from rat.routing_log import append_routing
from rat.lanes import canonical, quota_pool
from rat import model_ladder
from rat.ledger import extract_diff_events, extract_ollama_events, render_state_block
from rat.outcomes import HandoffOutcome, RouteDecision, RuntimeStatus, TurnOutcome, denied_dicts, score_candidate
from rat.log import warn
from rat.log_compressor import estimate_tokens
from rat.prompt_cache import (
    clear_session_fingerprints,
    deduplicate_history_turns,
    filter_unchanged_resumed_context,
    get_seen_radar_targets,
    load_project_instructions,
    record_radar_targets,
    record_resumed_context,
)
from rat.prompting import (
    DEFAULT_REPLY_STYLE,
    build_contextual_prompt,
    check_fix_prompt,
    edit_prompt_from_plan,
    frame_prompt,
    missed_turns_prompt,
)
from rat.resource_policy import classify_task, policy_enabled, skips_in_default_pass
from rat.rolling_summary import fold_turns
from rat import subchat
from rat.runlog import RunLogEntry, append_entry
from rat.store import SessionTurn, WakeupState, WorkspaceStore, project_slug
from rat.token_diet import build_repo_radar, is_diet_bypassed
from rat.verifier import apply_check, run_check, verify_result
from rat.vitals import is_correction
from rat.warm_pool import WarmProcessPool
from rat.worktree import TaskWorktree, cleanup_worktree, create_worktree, diff_between, snapshot_tree

def _env_on(name: str) -> bool:
    """A routing switch that is on unless set to 0/false/no/off."""
    return os.environ.get(name, "1").strip().lower() not in ("0", "false", "no", "off")


def claude_default_model() -> str | None:
    """Model for a Claude turn nobody pinned. RAT_CLAUDE_DEFAULT_MODEL overrides; "" or "cli" leaves it to the CLI (Opus)."""
    v = os.environ.get("RAT_CLAUDE_DEFAULT_MODEL", "sonnet").strip()
    return None if v.lower() in ("", "cli", "default") else v


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


def claude_default_effort() -> str | None:
    """Effort for a Claude turn nobody set (output + thinking are ~20% of spend). RAT_CLAUDE_DEFAULT_EFFORT overrides; "cli" leaves it to the CLI."""
    v = os.environ.get("RAT_CLAUDE_DEFAULT_EFFORT", "medium").strip()
    return None if v.lower() in ("", "cli", "default") else v


def _lane_is_stateful(agent: str) -> bool:
    """Does this lane resume a conversation across turns? Asked of the adapter, so aliases (orch, antigravity) agree."""
    try:
        return adapter_class(agent).stateful
    except ValueError:
        return False


def _plain_stdout_fallback(stdout: str) -> str:
    """Return plain stdout as fallback reply text, never raw JSON/NDJSON event streams."""
    text = (stdout or "").strip()
    if not text:
        return ""
    first_line = text.splitlines()[0].strip()
    if first_line.startswith("{"):
        try:
            obj = json.loads(first_line)
        except json.JSONDecodeError:
            return text
        if isinstance(obj, dict) and (
            "event" in obj
            or "step_update" in obj
            or obj.get("type") in ("system", "assistant", "user", "stream_event", "result", "content_block_delta", "message_start")
            or ("conversation_id" in obj and ("usage" in obj or "response" in obj or "result" in obj))
        ):
            return ""
    return text


def _prompt_breakdown(
    user_request: str, context_prompt: str, radar_block: str, final_prompt: str
) -> dict[str, int]:
    """Estimated tokens per part of the prompt sent this turn. Estimates only (len/4), not provider counts."""
    user_t = estimate_tokens(user_request)
    radar_t = estimate_tokens(radar_block) if radar_block else 0
    context_t = max(0, estimate_tokens(context_prompt) - user_t - radar_t)
    total_t = estimate_tokens(final_prompt)
    return {
        "user_request": user_t,
        "context_history_state": context_t,
        "radar": radar_t,
        "framing_style_mode": max(0, total_t - estimate_tokens(context_prompt)),
        "total": total_t,
    }


_FIX_DIFF_CAP = 6000  # chars of this turn's diff sent with a check-fix retry
_LOOP_TOKEN_BUDGET = 400_000


def _loop_token_budget() -> int:
    try:
        return int(os.environ.get("RAT_LOOP_TOKEN_BUDGET", _LOOP_TOKEN_BUDGET))
    except ValueError:
        return _LOOP_TOKEN_BUDGET  # RAT_LOOP_TOKEN_BUDGET: no escalation once the attempts so far spent this many tokens


class WakeupEngine:
    """Single headless engine powering both `wakeup` CLI subcommands and 2-pane TUI."""

    def __init__(self, cfg: WakeupConfig | None = None, store: WorkspaceStore | None = None) -> None:
        self.cfg = cfg or load_config()
        self.store = store or WorkspaceStore(self.cfg)
        self.warm_pool = WarmProcessPool()
        self._router: LearnedRouter | None = None
        self._fail_streaks: dict[str, int] = {}

    @property
    def router(self) -> LearnedRouter:
        """The learned (bandit) router; loaded once per engine from the state dir."""
        r = getattr(self, "_router", None)
        if r is None:
            r = self._router = LearnedRouter(self.cfg.router_file)
        return r

    # ── Runtime probing & routing ───────────────────────────────────────────

    def probe_runtimes(self) -> tuple[RuntimeStatus, ...]:
        return probe.probe_runtimes(self.cfg, self.store)

    def choose_agent(
        self,
        prompt: str = "",
        preferred: str | None = None,
        local_only: bool = False,
        runtimes: tuple[RuntimeStatus, ...] | None = None,
        allow_local_triage: bool = True,
        sticky_lane: str | None = None,
    ) -> RouteDecision:
        """Pick the lane for one turn.

        Order of rules: pinned lane, --local, local-first triage, cheap cloud model for light questions when no local
        model runs, then among the healthy lanes (resource policy applied): the lane already holding this chat's
        conversation (sticky), the learned router in `learned` mode, else the first in `default_order`.
        """
        probed = runtimes if runtimes is not None else self.probe_runtimes()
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
                raise RuntimeError(f"Agent `{key}` not found on PATH.")
            return RouteDecision(agent=key, reason=f"pinned ({st.note})", runtimes=probed)

        if local_only:
            st = by_name.get("ollama")
            if not st or not st.available:
                raise RuntimeError("`ollama` not found on PATH for --local.")
            return RouteDecision(agent="ollama", reason="forced --local (0 quota)", runtimes=probed, triaged_local=True)

        tier = classify_task(prompt).tier if prompt else "routine"
        # Local-first: short general questions go to Ollama (0 quota); the shell may escalate if confidence is low.
        if prompt and self.cfg.auto_triage and allow_local_triage and classify_intent(prompt) == "local":
            st = by_name.get("ollama")
            if st and st.available:
                return RouteDecision("ollama", "local-first: short general question", probed, triaged_local=True, task_tier=tier)
            # No local model: a light question still needs no premium model. agy-cheap runs a low-effort model.
            if _env_on("RAT_CHEAP_LIGHT") and any(
                (by_name.get(k) and by_name[k].available and by_name[k].healthy) for k in ("agy-gemini", "agy-claude")
            ):
                return RouteDecision("agy-cheap", "light question, no local model: cheap model", probed, task_tier=tier)

        # First pass: healthy lanes, minus stale quota readings on light/routine work (resource policy). A passed-over
        # lane stays a fallback, so a stale reading never blocks a turn.
        notes: list[str] = []
        use_policy = policy_enabled()
        eligible: list[str] = []
        for name in self.cfg.default_order:
            st = by_name.get(name)
            if st and st.available and st.healthy:
                if use_policy and skips_in_default_pass(st.quota_trust, tier):
                    notes.append(f"{name} passed over: quota reading stale ({st.quota_age_seconds or 0}s old)")
                    continue
                eligible.append(name)
        if eligible:
            sticky = canonical(sticky_lane) if sticky_lane else ""
            if sticky and sticky != eligible[0] and sticky in eligible and _env_on("RAT_STICKY_ROUTING"):
                # Resuming sends only the missed turns; moving lanes resends the history (up to history_chars).
                return RouteDecision(sticky, f"sticky: keeps the {sticky} conversation (no history resend)", probed,
                                     task_tier=tier, policy_notes=tuple(notes))
            mode = self.router.mode()
            # The local model only competes for light work; repo tasks stay on cloud lanes.
            arms = [n for n in eligible if n != "ollama" or tier == "light"]
            if mode != "order" and len(arms) > 1:
                pick = self.router.pick(tier, arms)
                if pick is not None and mode == "learned" and self.router.observations(tier) >= WARMUP:
                    return RouteDecision(pick.lane, pick.reason, probed, task_tier=tier, policy_notes=tuple(notes))
                if pick is not None:
                    notes.append(f"learned router ({mode}) would pick {pick.lane}")
            st = by_name[eligible[0]]
            return RouteDecision(agent=eligible[0], reason=f"auto ({st.note})", runtimes=probed, task_tier=tier, policy_notes=tuple(notes))

        for name in self.cfg.default_order:
            st = by_name.get(name)
            if st and st.available:
                return RouteDecision(agent=name, reason=f"fallback ({st.note})", runtimes=probed, task_tier=tier, policy_notes=tuple(notes))

        raise RuntimeError("No supported agent CLI found on PATH.")

    # ── Chat Health & Zero-Quota Handoff ────────────────────────────────────

    def assess_chat_health(self, turns: list[SessionTurn], lane: str | None = None) -> ChatHealth:
        eff_lane = lane or (turns[-1].agent if turns else None)
        return evaluate_chat_health(turns, self.cfg.chat_cap_for(eff_lane))

    def trim_chat(self, project_dir: Path, chat_id: str, state: WakeupState) -> tuple[int, int]:
        """Drop hidden upstream tool sludge in-place while keeping the exact same chat_id."""
        return handoff.trim_chat(self, project_dir, chat_id, state)

    def run_handoff(
        self,
        project_dir: Path,
        old_chat_id: str,
        state: WakeupState,
        use_ollama: bool = True,
        timeout: float = 25.0,
    ) -> HandoffOutcome:
        clear_session_fingerprints(f"{project_slug(project_dir.resolve())}:{old_chat_id}")
        return handoff.run_handoff(self, project_dir, old_chat_id, state, use_ollama=use_ollama, timeout=timeout)

    # ── Task Execution (single turn & parallel race) ────────────────────────

    def _cheap_agy_model(self) -> str:
        """Pick the cheapest AGY model without accidentally burning AI Credits when included quota exists."""
        from rat.adapters import DEFAULT_AGY_CHEAP_CLAUDE_MODEL, DEFAULT_AGY_CHEAP_MODEL

        g_d7, _ = self.store.effective_agy_quota("agy-gemini")
        c_d7, _ = self.store.effective_agy_quota("agy-claude")
        if (g_d7 is not None and g_d7 <= 0) and (c_d7 is None or c_d7 >= self.cfg.quota_floor_pct):
            return DEFAULT_AGY_CHEAP_CLAUDE_MODEL
        return DEFAULT_AGY_CHEAP_MODEL

    def execute_once(self, agent: str, prompt: str, workdir: Path, *args, **kwargs) -> TurnOutcome:
        """One agent turn in `workdir`; every process it starts gets the project's .env (see envfile)."""
        with envfile.use_project(workdir):
            return self._execute_once(agent, prompt, workdir, *args, **kwargs)

    def _execute_once(
        self,
        agent: str,
        prompt: str,
        workdir: Path,
        budget: Budget | None = None,
        model: str | None = None,
        use_worktree: bool = True,
        keep_worktree: bool = False,
        conversation_id: str | None = None,
        triaged_local: bool = False,
        on_delta=None,
        base_ctx_tokens: int = 0,
        on_progress=None,
        effort: str | None = None,
        mode: str = "build",
        on_tool=None,
        on_step=None,
        cancel_event=None,
        steer_queue=None,
        lean_mode: bool = True,
        warm_key: str | None = None,
        diet_state: WakeupState | None = None,
        call_meta: dict | None = None,
    ) -> TurnOutcome:
        if budget is not None:
            b = budget
        else:
            meta_tier = str((call_meta or {}).get("task_tier") or "routine")
            cap_tok, cap_calls = default_turn_caps(mode, meta_tier)
            b = Budget(
                max_steps=10,
                max_seconds=self.cfg.default_timeout,
                turn_token_cap=cap_tok,
                max_model_calls=cap_calls,
            )
        task_id = f"rat-{agent}-{uuid.uuid4().hex[:6]}"
        is_git = (workdir / ".git").exists()
        wt = create_worktree(workdir, task_id) if (is_git and use_worktree) else None
        run_dir = wt.path if wt else workdir
        self.cfg.raw_dir.mkdir(parents=True, exist_ok=True)
        raw_out = self.cfg.raw_dir / f"{task_id}.json"
        preserved_wt = False

        try:
            eff_model = model or (
                self.cfg.local_model if agent == "ollama" else (self._cheap_agy_model() if agent == "agy-cheap" else None)
            )
            if not eff_model and agent in ("claude", "claude_code"):
                eff_model = claude_default_model()  # unpinned Claude turns defaulted to Opus: 60% of spend
            if not effort and agent in ("claude", "claude_code"):
                effort = claude_default_effort()
            persist_claude = conversation_id == "__NEW__" or bool(conversation_id)
            eff_conv_id = None if conversation_id == "__NEW__" else conversation_id
            adp = get_adapter(
                agent,
                model=eff_model,
                conversation_id=eff_conv_id,
                effort=effort,
                mode=mode,
            )
            if agent in ("claude", "claude_code") and hasattr(adp, "persist_session"):
                adp.persist_session = persist_claude  # type: ignore[attr-defined]
            if hasattr(adp, "lean_mode"):
                adp.lean_mode = lean_mode  # type: ignore[attr-defined]

            if warm_key and isinstance(adp, AgyAdapter) and adp.binary == "agy":
                res, cache_read_tok = self.warm_pool.run_turn(
                    skey=warm_key,
                    binary="agy",
                    agent_name=agent,
                    workdir=run_dir,
                    model=eff_model,
                    effort=effort,
                    mode=mode,
                    lean_mode=lean_mode,
                    conversation_id=eff_conv_id,
                    prompt=prompt,
                    budget=b,
                    on_delta=on_delta,
                    base_ctx_tokens=base_ctx_tokens,
                    on_progress=on_progress,
                    on_tool=on_tool,
                    on_step=on_step,
                    cancel_event=cancel_event,
                )
                if cache_read_tok > 0:
                    self.store.record_diet_savings(diet_state or self.store.load_state(), "cache_read_tokens", cache_read_tok)
            else:
                run_kw: dict = {
                    "on_delta": on_delta,
                    "base_ctx_tokens": base_ctx_tokens,
                    "on_progress": on_progress,
                    "on_tool": on_tool,
                    "on_step": on_step,
                    "cancel_event": cancel_event,
                }
                if steer_queue is not None and getattr(adp, "supports_live_steer", False):
                    run_kw["steer_queue"] = steer_queue
                res = adp.run(prompt, run_dir, b, **run_kw)
            verdict = verify_result(res, prompt=prompt)
            resp_text = (
                res.response_text
                if res.response_text
                else ("\n".join(res.reported_claims) if res.reported_claims else _plain_stdout_fallback(res.stdout))
            )

            raw_out.write_text(
                json.dumps(
                    {
                        "task_id": task_id,
                        "agent": res.agent_name,
                        "version": res.agent_version,
                        "workdir": str(workdir),
                        "task": prompt,
                        "exit_code": res.exit_code,
                        "stdout": res.stdout,
                        "stderr": res.stderr,
                        "diff": res.diff,
                        "verdict": verdict.status,
                        "unsupported_claims": verdict.unsupported_claims,
                    },
                    indent=2,
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            meta = dict(call_meta or {})
            append_entry(
                self.cfg.runlog_file,
                RunLogEntry(
                    task_id=task_id,
                    agent=res.agent_name,
                    version=res.agent_version,
                    budget={"max_steps": b.max_steps, "max_seconds": b.max_seconds, "max_tokens": b.max_tokens},
                    tokens=res.tokens,
                    seconds=res.wall_seconds,
                    verdict=verdict.status,
                    raw_log_paths=[str(raw_out)],
                    turn_id=str(meta.get("turn_id", "")),
                    role=str(meta.get("role", "primary")),
                    model=eff_model or "",
                    route_reason=str(meta.get("route_reason", "")),
                    task_tier=str(meta.get("task_tier", "")),
                    quota_trust=str(meta.get("quota_trust", "")),
                    token_source="actual" if res.tokens else "none",
                    cost_usd=res.cost_usd,
                    est_tokens=estimate_tokens(prompt) + estimate_tokens(resp_text),
                    completed=res.exit_code == 0 and verdict.status != "rejected",
                    context_action=str(meta.get("context_action", "")),
                    context_saved_tokens=int(meta.get("context_saved_tokens", 0) or 0),
                ),
            )
            billable = res.uncached_tokens if res.uncached_tokens is not None else res.tokens
            if billable == 0 and res.cache_read_tokens > 0:
                billable = max(1, res.cache_read_tokens // 10)
            pool = quota_pool(agent, eff_model)
            if pool in ("agy-claude", "agy-gemini") and billable:
                self.store.record_agy_usage(pool, billable)

            # Never silently discard generated changes in an isolated worktree.
            if wt is not None and (keep_worktree or bool(res.diff.strip())):
                preserved_wt = True

            return TurnOutcome(
                task_id,
                res,
                verdict,
                raw_out,
                resp_text,
                triaged_local=triaged_local,
                worktree_path=wt.path if preserved_wt else None,
                worktree_branch=wt.branch if preserved_wt else None,
            )
        finally:
            if wt is not None and not preserved_wt:
                cleanup_worktree(wt)

    def execute_split(
        self, prompt: str, workdir: Path, chat_id: str, state: WakeupState,
        planner: str = "claude", editor: str = "agy-cheap", **kwargs,
    ) -> TurnOutcome:
        """Two turns: `planner` writes a plan in plan mode, then `editor` carries it out in build mode.
        A failed or empty plan ends it there. Spends the costly quota on thinking only."""
        kwargs.pop("pinned_agent", None)
        kwargs.pop("mode", None)
        kwargs.pop("model", None)
        plan = self.execute_chat_turn(prompt, workdir, chat_id, state, pinned_agent=planner, mode="plan", **kwargs)
        if plan.result.exit_code != 0 or not plan.response_text.strip():
            return plan
        return self.execute_chat_turn(
            edit_prompt_from_plan(prompt, plan.response_text), workdir, chat_id, state,
            pinned_agent=editor, mode="build", **kwargs,
        )

    def execute_chat_turn(self, prompt: str, workdir: Path, *args, **kwargs) -> TurnOutcome:
        """A chat turn, its escalation and the project check; every process started gets the project's .env.
        When the check fails, the agent gets its output and one more turn to fix it (RAT_FIX_CHECK=0: never)."""
        with envfile.use_project(workdir):
            out = self._execute_chat_turn(prompt, workdir, *args, **kwargs)
            cancel = kwargs.get("cancel_event")
            bypass_diet = bool(kwargs.get("bypass_diet", False))
            if (
                out.check is not None and not out.check.passed and out.worktree_path is None
                and not (cancel is not None and cancel.is_set())
                and os.environ.get("RAT_FIX_CHECK", "1") != "0"
            ):
                fix = check_fix_prompt(out.check, bypass_diet=bypass_diet)
                diff = out.result.diff.strip()
                if diff:
                    fix += f"\n\nYour edits this turn:\n```diff\n{diff[:_FIX_DIFF_CAP]}\n```"
                first = out
                out = self._execute_chat_turn(fix, workdir, *args, lean=True, role="check_fix", **kwargs)
                out = self._escalate_failed_check(prompt, first, out, workdir, args, kwargs)
            return out

    def _ladder_turns(self) -> dict[str, tuple[model_ladder.LadderPlan, str]]:
        """Per chat: the ladder plan of its last primary turn and that turn's prompt (check-fix retries reuse them)."""
        d = getattr(self, "_ladder_turn_map", None)
        if d is None:
            d = self._ladder_turn_map = {}
        return d

    def _ladder_plan(self, prompt: str, workdir: Path, chat_id: str, chat_key: str, pinned_agent: str | None,
                     model: str | None, role: str, lean: bool, downgraded: bool) -> model_ladder.LadderPlan | None:
        """The model-ladder rung for this turn, or None when the ladder does not apply.

        A primary turn plans afresh (and uses up a one-turn yes); a check-fix retry stays on the primary turn's rung; a
        budget downgrade or any other role leaves the ladder out."""
        turns = self._ladder_turns()
        if role == "check_fix":
            prev = turns.get(chat_key)
            return prev[0] if prev is not None else None
        if role != "primary" or lean:
            return None
        if downgraded:
            turns.pop(chat_key, None)
            return None
        try:
            settings = model_ladder.take_grant(self.store, workdir, chat_id)
        except OSError:
            settings = model_ladder.LadderSettings()
        plan = model_ladder.plan_turn(settings, classify_task(prompt).tier if prompt else "routine", pinned_agent, model)
        if plan is None:
            turns.pop(chat_key, None)
        else:
            turns[chat_key] = (plan, prompt)
        return plan

    def _escalation_lane(self, tried: str) -> str | None:
        """The first healthy cloud lane that is not `tried`, in default_order. None when there is no other."""
        for st in self.probe_runtimes():
            if st.name in self.cfg.default_order and st.name not in (tried, "ollama") and st.available and st.healthy:
                return st.name
        return None

    def _escalate_failed_check(self, prompt, first, second, workdir, args, kwargs):
        """The retry failed the check too: one last attempt on a different lane, within the token budget.

        Off with RAT_ESCALATE_CHECK=0. The new lane gets the original request plus the failing check output
        (it has not seen the chat), and the outcome of this attempt stands whether it passes or not.
        """
        cancel = kwargs.get("cancel_event")
        if (
            second.check is None or second.check.passed or second.worktree_path is not None
            or (cancel is not None and cancel.is_set())
            or os.environ.get("RAT_ESCALATE_CHECK", "1") == "0"
        ):
            return second
        spent = sum((o.result.tokens or 0) for o in (first, second))
        if spent >= _loop_token_budget():
            return second
        chat_id = args[0] if args else kwargs.get("chat_id")
        if chat_id and f"{project_slug(workdir.resolve())}:{chat_id}" in self._ladder_turns():
            return second  # model ladder: no silent lane switch; the turn carries an offer to climb instead
        lane = self._escalation_lane(second.result.agent_name)
        if lane is None:
            return second
        diff = second.result.diff.strip()
        ask = (
            f"{prompt}\n\nTwo earlier attempts by {second.result.agent_name} did not pass the project check.\n"
            f"{check_fix_prompt(second.check, bypass_diet=bool(kwargs.get('bypass_diet', False)))}"
        )
        if diff:
            ask += f"\n\nTheir edits so far:\n```diff\n{diff[:_FIX_DIFF_CAP]}\n```"
        return self._execute_chat_turn(ask, workdir, *args, role="check_escalation", **{**kwargs, "pinned_agent": lane})

    def _execute_chat_turn(
        self,
        prompt: str,
        workdir: Path,
        chat_id: str,
        state: WakeupState,
        pinned_agent: str | None = None,
        model: str | None = None,
        effort: str | None = None,
        mode: str = "build",
        on_delta=None,
        on_progress=None,
        auto_escalate: bool = True,
        extract_state: bool = True,
        use_worktree: bool = False,
        on_tool=None,
        on_step=None,
        cancel_event=None,
        steer_queue=None,
        bypass_diet: bool = False,
        bypass_budget: bool = False,
        lean: bool = False,
        role: str = "primary",
    ) -> TurnOutcome:
        all_turns = self.store.load_turns(workdir, chat_id=chat_id)
        profile = subchat.profile_for(self.store, workdir, chat_id)
        recent_turns = all_turns[-profile.recent_window:]
        eff_bypass = is_diet_bypassed(state, bypass_turn=bypass_diet)
        downgraded = False
        if not bypass_budget and not lean and role == "primary":
            b_eval = evaluate_chat_budget(
                self.store,
                workdir,
                chat_id,
                engine=self,
                lane=pinned_agent,
                model=model,
                task_tier=classify_task(prompt).tier if prompt else "routine",
            )
            if b_eval.blocked:
                raise BudgetExceededError(
                    f"chat token budget reached ({b_eval.spent_tokens:,} / {b_eval.cap_tokens:,} tok) — "
                    "use `/budget <N>k` or `/budget mode downgrade`"
                )
            if b_eval.should_auto_downgrade and b_eval.target_downgrade_lane:
                pinned_agent = b_eval.target_downgrade_lane
                downgraded = True
        chat_key = f"{project_slug(workdir.resolve())}:{chat_id}"
        ladder_plan = self._ladder_plan(prompt, workdir, chat_id, chat_key, pinned_agent, model, role, lean, downgraded)
        if ladder_plan is not None:
            pinned_agent, model = ladder_plan.lane, ladder_plan.model
        if role == "primary" and not lean and prompt and is_correction(prompt) and self.router.mode() != "order":
            try:
                self.router.penalize_last(chat_key)  # the last answer here was wrong: learn it as a failure
            except OSError:
                pass
        sticky: str | None = None
        if not pinned_agent and recent_turns:
            last_lane = canonical(recent_turns[-1].agent or "")
            if (
                last_lane not in ("ollama", "handoff")
                and _lane_is_stateful(last_lane)
                and self.store.get_conversation_id(workdir, last_lane, state, chat_id=chat_id)
            ):
                sticky = last_lane
        has_cloud_thread = any(t.agent not in ("ollama", "handoff") for t in recent_turns)
        decision = self.choose_agent(
            prompt=prompt,
            preferred=pinned_agent,
            allow_local_triage=not has_cloud_thread,
            sticky_lane=sticky,
        )
        agent = decision.agent
        is_stateful = _lane_is_stateful(agent)
        conv_id = self.store.get_conversation_id(workdir, agent, state, chat_id=chat_id) if is_stateful else None
        chat_health = self.assess_chat_health(recent_turns, lane=agent)
        base_ctx = chat_health.last_tokens
        session_state = self.store.get_session_state(workdir, chat_id=chat_id)
        ledger_state_block = render_state_block(session_state, workdir.name)
        parent_id = subchat.parent_of(self.store, workdir, chat_id)
        if parent_id:
            # A subchat sees its parent's project notes, never the parent's conversation.
            parent_state = self.store.get_session_state(workdir, chat_id=parent_id)
            if not parent_state.is_empty():
                parent_block = render_state_block(parent_state, workdir.name)
                ledger_state_block = f"{parent_block}\n\n{ledger_state_block}" if not session_state.is_empty() else parent_block
        state_block = ledger_state_block
        rotated_from = 0
        ctx_decision: ContextDecision | None = None
        if conv_id and not lean and is_stateful:
            active_files = tuple(session_state.files[-5:])
            _, earlier_preview = self.store.get_rolling_summary(workdir, chat_id=chat_id)
            hist_est = min(
                profile.history_chars // 4,
                sum(estimate_tokens(t.prompt) + min(125, estimate_tokens(t.response)) for t in recent_turns),
            )
            ws_est = min(2000, 400 * len(active_files)) if active_files else 0
            seed_est = max(500, estimate_tokens(ledger_state_block) + estimate_tokens(earlier_preview) + hist_est + ws_est)
            ctx_decision = decide_context(
                ContextInputs(
                    lane=agent,
                    mode=mode,
                    task_tier=decision.task_tier or "routine",
                    context_tokens=base_ctx,
                    seed_tokens=seed_est,
                    idle_seconds=idle_seconds_for_lane(all_turns, agent),
                    health=chat_health,
                    prompt_overlap=prompt_overlap_score(prompt, recent_turns),
                    active_files=active_files,
                    hard_cap=profile.rotate_tokens,
                    cache_known=any(t.cache_read_tokens is not None for t in recent_turns[-2:]),
                    has_working_set=bool(active_files),
                )
            )
            if ctx_decision.action in ("cold_reset", "surgical_reset"):
                # Start a fresh upstream thread; the else-branch below rebuilds context from compact summary + ledger.
                self.store.clear_conversation_id(workdir, agent, state, chat_id=chat_id)
                self.warm_pool.close_session(chat_key)
                conv_id = None
                rotated_from = base_ctx
                base_ctx = 0
                ws_digest = build_working_set_seed(workdir, active_files, prompt=prompt)
                if ws_digest:
                    state_block = f"{state_block.strip()}\n\n{ws_digest}" if state_block.strip() else ws_digest
        proj_instructions = "" if lean else load_project_instructions(workdir)
        dedup_history_saved = 0
        resumed_thread = bool(conv_id and not eff_bypass and not lean)
        resumed_saved = 0
        eff_state_block = state_block
        eff_proj_instructions = proj_instructions
        if resumed_thread and conv_id:
            eff_state_block, eff_proj_instructions, resumed_saved = filter_unchanged_resumed_context(
                f"{chat_key}:{agent}:{conv_id}",
                state_block=state_block,
                project_instructions=proj_instructions,
            )
            style_txt = os.environ.get("WAKEUP_REPLY_STYLE", DEFAULT_REPLY_STYLE).strip()
            if style_txt:
                resumed_saved += estimate_tokens(f"[REPLY STYLE: {style_txt}]")
        if lean:
            # Check-fix retry: the prompt already carries the check output and diff; skip history and state.
            full_prompt = prompt
        elif conv_id:
            synced_n = self.store.get_synced_turn_count(workdir, agent, state, chat_id=chat_id)
            missed_turns = all_turns[synced_n:]
            full_prompt = missed_turns_prompt(prompt, missed_turns)
            if eff_state_block.strip():
                if missed_turns:
                    full_prompt = f"{eff_state_block.strip()}\n\n{full_prompt}"
                else:
                    full_prompt = f"{eff_state_block.strip()}\n\nCurrent user request:\n{prompt}"
        else:
            if not eff_bypass and recent_turns:
                _, dedup_history_saved = deduplicate_history_turns(
                    [(t.agent, t.prompt, t.response) for t in recent_turns]
                )
            covered, earlier = self.store.get_rolling_summary(workdir, chat_id=chat_id)
            if covered > len(all_turns) - len(recent_turns):
                earlier = ""  # stale (turns were popped or trimmed): ignore
            full_prompt = build_contextual_prompt(
                prompt,
                recent_turns,
                state_block=state_block,
                bypass_diet=eff_bypass,
                earlier_summary=earlier,
                max_chars=profile.history_chars,
            )

        radar_block = ""
        radar_saved = 0
        radar_labels: list[str] = []
        r_hits: list = []
        if (
            not eff_bypass
            and getattr(state, "assist_mode", True)
            and not lean
            and os.environ.get("WAKEUP_NO_ASSIST") != "1"
            and agent != "ollama"
        ):
            seen_radar = get_seen_radar_targets(f"{chat_key}:{agent}:{conv_id}") if conv_id else None
            radar_block, r_hits, radar_saved = build_repo_radar(
                prompt,
                workdir,
                recent_turns,
                seen_targets=seen_radar,
            )
            radar_labels = [f"{h.rel_path}#{h.symbol}" if h.symbol else h.rel_path for h in r_hits[:2]]

        if not lean and agent != "ollama":
            try:
                gh_block = github_ctx.turn_block(workdir, prompt)
            except Exception:  # GitHub context is a bonus; never fail a turn over it
                gh_block = ""
            if gh_block:
                radar_block = f"{radar_block.strip()}\n\n{gh_block}".strip()

        context_prompt = full_prompt
        full_prompt = frame_prompt(
            full_prompt,
            mode,
            radar_block=radar_block,
            project_instructions=eff_proj_instructions,
            include_reply_style=not resumed_thread,
        )
        if ladder_plan is not None and role == "primary" and ladder_plan.rung < ladder_plan.ceiling:
            full_prompt = f"{full_prompt}\n\n{model_ladder.escalate_instruction()}"
        turn_breakdown = _prompt_breakdown(prompt, context_prompt, radar_block, full_prompt)

        eff_conv_arg = conv_id if conv_id else ("__NEW__" if agent in ("claude", "claude_code") else None)
        snapshot_before = snapshot_tree(workdir)
        turn_id = uuid.uuid4().hex[:12]
        trust = next((r.quota_trust for r in decision.runtimes if r.name == agent), "")
        exec_kw: dict = {
            "agent": agent,
            "prompt": full_prompt,
            "workdir": workdir,
            "model": model,
            "use_worktree": use_worktree,
            "conversation_id": eff_conv_arg,
            "triaged_local": decision.triaged_local,
            "on_delta": on_delta,
            "base_ctx_tokens": base_ctx,
            "on_progress": on_progress,
            "effort": effort,
            "mode": mode,
            "on_tool": on_tool,
            "on_step": on_step,
            "cancel_event": cancel_event,
            "lean_mode": getattr(state, "lean_mode", True),
            "warm_key": f"{project_slug(workdir.resolve())}:{chat_id}" if not use_worktree else None,
            "diet_state": state,
            "call_meta": {
                "turn_id": turn_id,
                "role": role,
                "route_reason": ladder_plan.reason if ladder_plan is not None else decision.reason,
                "task_tier": decision.task_tier,
                "quota_trust": trust,
                "context_action": ctx_decision.action if ctx_decision is not None else "",
                "context_saved_tokens": (
                    max(0, ctx_decision.net_saving)
                    if ctx_decision is not None and ctx_decision.action in ("cold_reset", "surgical_reset")
                    else 0
                ),
            },
        }
        if steer_queue is not None:
            exec_kw["steer_queue"] = steer_queue
        if ladder_plan is not None:
            exec_kw["budget"] = Budget(
                max_steps=10, max_seconds=self.cfg.default_timeout,
                turn_token_cap=ladder_plan.cap_tokens, max_model_calls=ladder_plan.max_model_calls,
            )
        outcome = self.execute_once(**exec_kw)

        cancelled = bool(cancel_event is not None and cancel_event.is_set())
        ep_label: Literal["verified", "low", ""] = ""
        ep_note = ""
        escalated_from: str | None = None

        if not cancelled and decision.triaged_local and agent == "ollama":
            ep_label, ep_note = assess_local_confidence(prompt, outcome.response_text)
            if ep_label == "low" and auto_escalate:
                try:
                    cloud_dec = self.choose_agent(prompt=prompt, preferred=None, allow_local_triage=False)
                except (RuntimeError, ValueError) as exc:
                    cloud_dec = None
                    ep_note = f"{ep_note}; escalation unavailable: {exc}"
                if cloud_dec is not None and cloud_dec.agent == "ollama":
                    cloud_dec = None
                    ep_note = f"{ep_note}; escalation unavailable: no cloud agent"
                if cloud_dec is not None:
                    c_agent = cloud_dec.agent
                    c_conv = self.store.get_conversation_id(workdir, c_agent, state, chat_id=chat_id) if c_agent.startswith("agy") else None
                    c_resumed = bool(c_conv and not eff_bypass)
                    c_state, c_inst = state_block, proj_instructions
                    if c_resumed and c_conv:
                        c_state, c_inst, _ = filter_unchanged_resumed_context(
                            f"{chat_key}:{c_agent}:{c_conv}",
                            state_block=state_block,
                            project_instructions=proj_instructions,
                        )
                    if c_conv:
                        c_base = f"{c_state.strip()}\n\nCurrent user request:\n{prompt}" if c_state.strip() else prompt
                    else:
                        c_base = build_contextual_prompt(prompt, recent_turns, state_block=state_block, bypass_diet=eff_bypass, max_chars=profile.history_chars)
                    c_prompt = frame_prompt(
                        c_base,
                        mode,
                        radar_block=radar_block,
                        project_instructions=c_inst,
                        include_reply_style=not c_resumed,
                    )
                    try:
                        cloud_outcome = self.execute_once(
                            agent=c_agent,
                            prompt=c_prompt,
                            workdir=workdir,
                            use_worktree=False,
                            conversation_id=c_conv,
                            triaged_local=False,
                            on_delta=on_delta,
                            effort=effort,
                            mode=mode,
                            on_tool=on_tool,
                            cancel_event=cancel_event,
                            call_meta={
                                "turn_id": turn_id,
                                "role": "escalation",
                                "route_reason": f"escalated from ollama: {ep_note}",
                                "task_tier": decision.task_tier,
                                "quota_trust": next((r.quota_trust for r in decision.runtimes if r.name == c_agent), ""),
                            },
                        )
                    except Exception as exc:  # keep the local result; report the failure
                        cloud_outcome = None
                        ep_note = f"{ep_note}; escalation to {c_agent} failed: {exc}"
                    if cloud_outcome is not None and cloud_outcome.result.exit_code == 0:
                        outcome = cloud_outcome
                        agent = c_agent
                        escalated_from = "ollama"
                        ep_label = ""  # cloud answer is not independently verified
                        ep_note = f"auto-escalated from local ({ep_note})"
                    elif cloud_outcome is not None:
                        ep_note = f"{ep_note}; escalation to {c_agent} failed (exit {cloud_outcome.result.exit_code})"

        try:
            append_routing(
                self.cfg.routing_file, turn_id=turn_id, prompt=prompt, intent=classify_intent(prompt),
                route_agent=decision.agent, route_reason=decision.reason, triaged_local=decision.triaged_local,
                epistemic_label=ep_label, escalated=escalated_from is not None, final_agent=agent,
                completed=outcome.result.exit_code == 0 and outcome.verdict.status != "rejected",
                notes=tuple(getattr(decision, "policy_notes", ()) or ()),
            )
        except OSError:
            pass  # routing log is best-effort; never fail a turn over it

        # Task-scoped diff: only what this turn changed, so /undo never touches earlier edits.
        snapshot_after = snapshot_tree(workdir)
        if snapshot_before and snapshot_after:
            turn_diff = diff_between(workdir, snapshot_before, snapshot_after)
            outcome = replace(outcome, result=replace(outcome.result, diff=turn_diff))

        # Project check: rat runs it itself, so "done" rests on evidence it produced, not the agent's word.
        check_cmd = self.store.get_check_cmd(workdir)
        changed = bool(outcome.result.diff.strip()) or outcome.worktree_path is not None
        hook_dir = outcome.worktree_path or workdir
        if check_cmd and not cancelled and mode == "build" and changed and outcome.result.exit_code == 0:
            check = run_check(check_cmd, hook_dir, timeout=float(self.cfg.default_timeout))
            self.store.save_last_check(workdir, check)
            outcome = replace(outcome, verdict=apply_check(outcome.verdict, check), check=check)

        if not cancelled:
            hook_env = {"RAT_AGENT": agent, "RAT_VERDICT": outcome.verdict.status}
            if outcome.result.exit_code == 0:
                tc_res = run_hooks("on_turn_complete", hook_dir, changed=changed, mode=mode, extra_env=hook_env)
                failed_tc = [h for h in tc_res if not h.passed]
                if failed_tc:
                    claims = [
                        *outcome.verdict.unsupported_claims,
                        *(f"hook `{h.name}` failed (exit {h.exit_code}): {h.last_line}" for h in failed_tc),
                    ]
                    outcome = replace(
                        outcome,
                        verdict=replace(outcome.verdict, status="rejected", unsupported_claims=claims),
                    )
            if outcome.verdict.status in ("low", "rejected"):
                hook_env["RAT_VERDICT"] = outcome.verdict.status
                run_hooks("on_verify_fail", hook_dir, changed=changed, mode=mode, extra_env=hook_env)

        if ladder_plan is not None and not cancelled:
            original = self._ladder_turns().get(chat_key, (ladder_plan, prompt))[1]
            offer = model_ladder.offer_after_turn(
                ladder_plan, original, outcome.response_text, outcome.result.diff,
                check_failed=outcome.check is not None and not outcome.check.passed,
                cap_hit=outcome.result.stopped_reason == "turn_cap",
                cap_detail=outcome.result.stopped_detail,
            )
            if offer is not None:
                outcome = replace(outcome, ladder_offer=offer)

        if not cancelled:
            self._learn_from_turn(decision, agent, escalated_from, outcome, prompt, chat_key)

        if outcome.result.conversation_id and _lane_is_stateful(agent):  # agent may have escalated above
            self.store.set_conversation_id(workdir, agent, outcome.result.conversation_id, state, chat_id=chat_id)
        cap_reset = (
            not cancelled
            and outcome.result.stopped_reason == "turn_cap"
            and os.environ.get("RAT_CAP_RESET", "1") != "0"
            and _lane_is_stateful(agent)
        )
        streak_key = f"{chat_key}:{agent}"
        if not cancelled and _lane_is_stateful(agent):
            failed = outcome.result.exit_code != 0 or outcome.verdict.status in ("low", "rejected")
            self._fail_streaks[streak_key] = self._fail_streaks.get(streak_key, 0) + 1 if failed else 0
            limit = _env_int("RAT_FAIL_STREAK", 3)
            if limit > 0 and self._fail_streaks[streak_key] >= limit:
                cap_reset = True  # retries on a long failing thread re-read it every time; start clean instead
                self._fail_streaks[streak_key] = 0
        if cap_reset:  # a capped or repeatedly failing turn leaves a bloated thread; the next turn starts fresh
            self.store.clear_conversation_id(workdir, agent, state, chat_id=chat_id)
        eff_conv_id = None if cap_reset else (outcome.result.conversation_id or conv_id)
        if not cancelled and not lean and eff_conv_id and _lane_is_stateful(agent):
            eff_conv_key = f"{chat_key}:{agent}:{eff_conv_id}"
            record_resumed_context(
                eff_conv_key,
                state_block=ledger_state_block,
                project_instructions=proj_instructions,
            )
            if r_hits:
                record_radar_targets(eff_conv_key, r_hits)
        if (
            not cancelled
            and ctx_decision is not None
            and ctx_decision.action in ("cold_reset", "surgical_reset")
            and ctx_decision.net_saving > 0
        ):
            self.store.record_diet_event(
                state,
                category="handoff_saved_tokens",
                strategy="context_reset",
                label=ctx_decision.action,
                original_tokens=ctx_decision.keep_cost,
                compressed_tokens=ctx_decision.reset_cost,
                saved_tokens=ctx_decision.net_saving,
                preview_note=ctx_decision.reason,
            )
        if not cancelled and is_stateful:
            self.store.set_synced_turn_count(workdir, agent, len(all_turns) + 1, state, chat_id=chat_id)
        if not cancelled and resumed_saved > 0:
            self.store.record_diet_event(
                state,
                category="dedup_saved_tokens",
                strategy="resume_dedup",
                label="resumed thread framing/state",
                original_tokens=resumed_saved,
                compressed_tokens=0,
                saved_tokens=resumed_saved,
                preview_note="omitted redundant reply style and unchanged instructions/state",
            )
        if not cancelled and not eff_bypass and getattr(state, "lean_mode", True) and not conv_id and is_stateful:
            self.store.record_diet_savings(state, "lean_saved_tokens", 12_000)
        if not cancelled and radar_saved > 0:
            self.store.record_diet_event(
                state,
                category="radar_saved_tokens",
                strategy="code_slice",
                label=", ".join(radar_labels) or "repo radar",
                original_tokens=radar_saved + 80,
                compressed_tokens=80,
                saved_tokens=radar_saved,
                preview_note="local multi-lang radar map avoided broad search",
            )
        if not cancelled and dedup_history_saved > 0:
            self.store.record_diet_event(
                state,
                category="dedup_saved_tokens",
                strategy="cache_dedup",
                label="session turn history",
                original_tokens=dedup_history_saved + 60,
                compressed_tokens=60,
                saved_tokens=dedup_history_saved,
                preview_note="repeated earlier prompt collapsed to back-reference",
            )

        if cancelled:
            if outcome.result.diff.strip():
                self.store.append_turn(
                    workdir,
                    SessionTurn.make(
                        agent=outcome.result.agent_name,
                        prompt=prompt,
                        response=outcome.response_text or "(cancelled)",
                        verdict="cancelled",
                        diff=outcome.result.diff,
                        tokens=outcome.result.tokens,
                        context_tokens=outcome.result.context_tokens,
                        denied=denied_dicts(outcome),
                        breakdown=turn_breakdown,
                        raw_path=str(outcome.raw_path),
                    ),
                    chat_id=chat_id,
                )
            return outcome

        self.store.append_turn(
            workdir,
            SessionTurn.make(
                agent=outcome.result.agent_name,
                prompt=prompt,
                response=outcome.response_text,
                verdict=outcome.verdict.status,
                diff=outcome.result.diff,
                tokens=outcome.result.tokens,
                cache_read_tokens=(
                    outcome.result.cache_read_tokens
                    if (outcome.result.cache_read_tokens > 0 or outcome.result.uncached_tokens is not None)
                    else None
                ),
                context_tokens=outcome.result.context_tokens,
                unsupported_claims=outcome.verdict.unsupported_claims,
                denied=denied_dicts(outcome),
                breakdown=turn_breakdown,
                check_passed=outcome.check.passed if outcome.check is not None else None,
                raw_path=str(outcome.raw_path),
            ),
            chat_id=chat_id,
        )
        # Not set_active_chat here: a turn finishing in the background must not pull the user to its chat.
        self._refresh_rolling_summary(workdir, chat_id)

        # Deterministic SLSC ledger update (diff files always immediate; Ollama extraction optional & non-blocking)
        turn_num = len(self.store.load_turns(workdir, chat_id=chat_id))
        diff_evs = extract_diff_events(outcome.result.diff or "", turn=turn_num)
        if diff_evs:
            self.store.append_ledger_events(workdir, diff_evs, chat_id=chat_id)

        if extract_state and outcome.result.exit_code == 0 and shutil.which("ollama"):
            def _bg_extract() -> None:
                evs = extract_ollama_events(prompt, outcome.response_text, turn=turn_num, local_model=self.cfg.local_model)
                if evs:
                    self.store.append_ledger_events(workdir, evs, chat_id=chat_id)

            threading.Thread(target=_bg_extract, daemon=True).start()

        # replace(), not a fresh TurnOutcome: check, worktree_path/branch and ladder_offer must survive to the caller.
        return replace(
            outcome,
            epistemic_label=ep_label,
            epistemic_note=ep_note,
            escalated_from=escalated_from,
            ledger_added=len(diff_evs),
            rotated_from_tokens=rotated_from,
            context_action=ctx_decision.action if ctx_decision is not None else "",
            context_reason=ctx_decision.reason if ctx_decision is not None else "",
            context_saved_tokens=(
                max(0, ctx_decision.net_saving)
                if ctx_decision is not None and ctx_decision.action in ("cold_reset", "surgical_reset")
                else 0
            ),
        )

    def _learn_from_turn(self, decision: RouteDecision, agent: str, escalated_from: str | None,
                         outcome: TurnOutcome, prompt: str, chat_key: str) -> None:
        """Feed the turn's result to the learned router (not in `order` mode). Best effort: never fails a turn."""
        router = self.router
        if router.mode() == "order":
            return
        tier = getattr(decision, "task_tier", "") or (classify_task(prompt).tier if prompt else "routine")
        ok = (
            outcome.result.exit_code == 0
            and outcome.verdict.status != "rejected"
            and not (outcome.check is not None and not outcome.check.passed)
        )
        try:
            if escalated_from:
                router.observe(tier, canonical(escalated_from), False, None, save=False)
            router.observe(tier, canonical(agent), ok, outcome.result.tokens, chat_key=chat_key)
        except OSError:
            pass

    def _refresh_rolling_summary(self, workdir: Path, chat_id: str) -> None:
        """Fold turns that left the prompt window into the summary, in the background."""
        turns = self.store.load_turns(workdir, chat_id=chat_id)
        aged_end = len(turns) - subchat.profile_for(self.store, workdir, chat_id).recent_window
        covered, prev = self.store.get_rolling_summary(workdir, chat_id=chat_id)
        if covered > aged_end or aged_end <= covered:
            return
        aged = turns[covered:aged_end]
        model = self.cfg.local_model

        def _run() -> None:
            text = fold_turns(prev, aged, local_model=model)
            self.store.set_rolling_summary(workdir, chat_id, aged_end, text)

        threading.Thread(target=_run, daemon=True).start()

    def execute_slsc_verify(
        self,
        prompt: str,
        workdir: Path,
        k: int = 3,
    ) -> tuple[str, Literal["verified", "low"], str, list[str]]:
        """Run k local Ollama samples and score SLSC self-consistency ('verified' vs 'low')."""
        b = Budget(max_steps=4, max_seconds=45, max_tokens=2048)
        adp = get_adapter("ollama", model=self.cfg.local_model)
        samples: list[str] = []
        for _ in range(max(2, k)):
            res = adp.run(prompt, workdir, b)
            samples.append(res.stdout.strip())
        ep_label, ep_note = assess_local_confidence(prompt, samples[0], other_responses=samples[1:])
        return samples[0], ep_label, ep_note, samples

    def execute_race(
        self,
        agents: list[str],
        prompt: str,
        workdir: Path,
        budget: Budget | None = None,
        *,
        on_event=None,
        model: str | None = None,
        effort: str | None = None,
        mode: str = "build",
    ) -> tuple[list[TurnOutcome], TurnOutcome]:
        completed = 0
        lock = threading.Lock()
        total = len(agents)
        if on_event:
            on_event({"phase": "worktree", "detail": f"preparing {total} isolated worktrees", "completedLanes": 0, "totalLanes": total})

        def run_lane(agent: str) -> TurnOutcome | None:
            nonlocal completed
            started = __import__("time").monotonic()
            if on_event:
                on_event({"phase": "running", "lane": agent, "laneStatus": "running", "detail": f"{agent}: executing in worktree", "completedLanes": completed, "totalLanes": total})
            def progress(tokens, exact, step):
                if on_event:
                    on_event({"phase": "running", "lane": agent, "laneStatus": "running", "detail": f"{agent}: {tokens} tokens", "completedLanes": completed, "totalLanes": total})
            def tool(step, verb, detail, tokens, exact, elapsed):
                if on_event:
                    on_event({"phase": "running", "lane": agent, "laneStatus": "running", "detail": f"{agent}: {verb} {detail}".strip(), "completedLanes": completed, "totalLanes": total})
            def step(step_id, verb, summary, detail, status, tokens, exact, elapsed):
                if on_event:
                    clean = (summary or detail or verb).strip().splitlines()[0][:64]
                    on_event({"phase": "running", "lane": agent, "laneStatus": "running", "detail": f"{agent}: {clean}", "completedLanes": completed, "totalLanes": total})
            try:
                outcome = self.execute_once(agent, prompt, workdir, budget, model, True, False, None, False,
                                            effort=effort, mode=mode, on_progress=progress, on_tool=tool, on_step=step)
            except Exception as exc:  # one lane crashing must not discard the other lanes' finished work
                warn("race: lane %s crashed: %s", agent, exc)
                with lock:
                    completed += 1
                    done = completed
                if on_event:
                    on_event({"phase": "verifying" if done >= total else "running", "lane": agent, "laneStatus": "error",
                              "detail": f"{agent}: crashed ({type(exc).__name__})", "completedLanes": done, "totalLanes": total})
                return None
            with lock:
                completed += 1
                done = completed
            if on_event:
                on_event({"phase": "verifying" if done >= total else "running", "lane": agent, "laneStatus": "done" if outcome.result.exit_code == 0 else "error", "verdict": outcome.verdict.status, "seconds": round(__import__("time").monotonic() - started, 2), "detail": f"{agent}: {outcome.verdict.status}", "completedLanes": done, "totalLanes": total})
            return outcome

        with ThreadPoolExecutor(max_workers=len(agents)) as pool:
            results = [f.result() for f in [pool.submit(run_lane, agent) for agent in agents]]
        outcomes = [o for o in results if o is not None]
        if not outcomes:
            raise RuntimeError("every race lane crashed: " + ", ".join(agents))
        winner = max(outcomes, key=score_candidate)
        if on_event:
            on_event({"phase": "verifying", "detail": "scoring verified candidates", "completedLanes": total, "totalLanes": total})
        for o in outcomes:
            if o is not winner and o.worktree_path is not None and o.worktree_branch is not None:
                cleanup_worktree(TaskWorktree(workdir, o.worktree_path, o.worktree_branch))
        return outcomes, winner
