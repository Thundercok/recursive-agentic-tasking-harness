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

from rat import envfile, handoff, probe, routing
from rat.adapters import AgyAdapter, get_adapter
from rat.adapters.base import Budget
from rat.budget_guard import BudgetExceededError, evaluate_chat_budget
from rat.config import WakeupConfig, load_config
from rat.context_controller import (
    default_turn_caps,
)
from rat.health import ChatHealth, evaluate_chat_health
from rat.intent import assess_local_confidence, classify_intent
from rat.learned_router import LearnedRouter
from rat.routing_log import append_routing
from rat.lanes import canonical, quota_pool
from rat import model_ladder
from rat.ledger import extract_diff_events, extract_ollama_events
from rat.outcomes import HandoffOutcome, RouteDecision, RuntimeStatus, TurnOutcome, denied_dicts, score_candidate
from rat.log import warn
from rat.log_compressor import estimate_tokens
from rat.prompt_cache import (
    clear_session_fingerprints,
)
from rat.prompting import (
    check_fix_prompt,
    edit_prompt_from_plan,
)
from rat.resource_policy import classify_task
from rat.rolling_summary import fold_turns
from rat import subchat
from rat.runlog import RunLogEntry, append_entry
from rat.store import SessionTurn, WakeupState, WorkspaceStore, project_slug
from rat.token_diet import is_diet_bypassed
from rat.verifier import verify_result
from rat.vitals import is_correction
from rat.warm_pool import WarmProcessPool
from rat.worktree import TaskWorktree, cleanup_worktree, create_worktree, snapshot_tree

from rat.escalation import escalate_local
from rat.turn_verify import verify_outcome
from rat.turn_context import prepare_turn_context, record_diet_events, settle_conversation, sticky_lane  # noqa: E402
from rat.turn_budget import (  # noqa: E402  (re-exported: tests and shells import these from here)
    FIX_DIFF_CAP as _FIX_DIFF_CAP,
    FailStreaks,
    claude_default_effort,
    claude_default_model,
    loop_token_budget as _loop_token_budget,
)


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


class WakeupEngine:
    """Single headless engine powering both `wakeup` CLI subcommands and 2-pane TUI."""

    def __init__(self, cfg: WakeupConfig | None = None, store: WorkspaceStore | None = None) -> None:
        self.cfg = cfg or load_config()
        self.store = store or WorkspaceStore(self.cfg)
        self.warm_pool = WarmProcessPool()
        self._router: LearnedRouter | None = None
        self._fail_streaks = FailStreaks()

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
        """Pick the lane for one turn; the rules live in rat/routing.py."""
        probed = runtimes if runtimes is not None else self.probe_runtimes()
        return routing.choose_agent(self.cfg, self.router, probed, prompt, preferred, local_only, allow_local_triage, sticky_lane)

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
        sticky = sticky_lane(self.store, workdir, state, chat_id, recent_turns, pinned_agent)
        has_cloud_thread = any(t.agent not in ("ollama", "handoff") for t in recent_turns)
        decision = self.choose_agent(
            prompt=prompt,
            preferred=pinned_agent,
            allow_local_triage=not has_cloud_thread,
            sticky_lane=sticky,
        )
        agent = decision.agent
        tc = prepare_turn_context(
            self.store, self.warm_pool, workdir, chat_id, state, chat_key, prompt, mode, decision,
            all_turns, recent_turns, profile, self.assess_chat_health(recent_turns, lane=agent),
            lean=lean, eff_bypass=eff_bypass, ladder_plan=ladder_plan, role=role,
        )
        conv_id, ctx_decision, full_prompt = tc.conv_id, tc.ctx_decision, tc.full_prompt
        proj_instructions = tc.proj_instructions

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
            "base_ctx_tokens": tc.base_ctx,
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
                "context_saved_tokens": tc.rotation_saved_tokens,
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
        esc = escalate_local(
            self, outcome, agent, decision, prompt, workdir, chat_id, state, chat_key, mode, tc,
            recent_turns=recent_turns, history_chars=profile.history_chars, turn_id=turn_id, cancelled=cancelled,
            auto_escalate=auto_escalate, effort=effort, on_delta=on_delta, on_tool=on_tool, cancel_event=cancel_event,
        )
        outcome, agent, ep_label, ep_note, escalated_from = esc.outcome, esc.agent, esc.label, esc.note, esc.escalated_from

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

        outcome = verify_outcome(
            self.store, workdir, outcome, agent, mode, snapshot_before,
            cancelled=cancelled, timeout=float(self.cfg.default_timeout),
        )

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

        settle_conversation(
            self.store, workdir, state, chat_id, chat_key, agent, outcome,
            conv_id=conv_id, cancelled=cancelled, lean=lean, fail_streaks=self._fail_streaks,
            ledger_state_block=tc.ledger_state_block, proj_instructions=proj_instructions, r_hits=tc.r_hits,
        )
        if not cancelled:
            if tc.is_stateful:
                self.store.set_synced_turn_count(workdir, agent, len(all_turns) + 1, state, chat_id=chat_id)
            record_diet_events(self.store, state, tc, lean_mode_on=getattr(state, "lean_mode", True))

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
                        breakdown=tc.breakdown,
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
                breakdown=tc.breakdown,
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
            rotated_from_tokens=tc.rotated_from,
            context_action=ctx_decision.action if ctx_decision is not None else "",
            context_reason=ctx_decision.reason if ctx_decision is not None else "",
            context_saved_tokens=tc.rotation_saved_tokens,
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
