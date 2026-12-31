"""The headless engine behind the shell and the CLI: route a prompt to an agent, run the turn, record it.

Kept here: routing (`choose_agent`) and turn execution. Pieces with no engine state live in their own modules:
intent.py (local vs repo), prompting.py (what a turn sends), probe.py (installed CLIs and quota), handoff.py
(/trim, /handoff), outcomes.py (the result types).
"""
from __future__ import annotations

import time

import os
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Literal

from rat import chat_name, envfile, handoff, jobs, probe, routing
from rat.adapters import get_adapter
from rat.adapters.base import Budget
from rat.budget_guard import evaluate_chat_budget, usd_cap_reason
from rat.config import WakeupConfig, load_config
from rat.context_controller import (
    assess_topic_shift,
    default_turn_caps,
    turn_seconds,
)
from rat.health import ChatHealth, evaluate_chat_health
from rat.intent import assess_local_confidence, classify_intent
from rat.learned_router import LearnedRouter
from rat.routing_log import append_turn
from rat.lanes import canonical
from rat import model_ladder
from rat.order import has_climbed, size_of
from rat.outcomes import HandoffOutcome, RouteDecision, RuntimeStatus, TurnOutcome, score_candidate
from rat.log import warn
from rat.prompt_cache import (
    clear_session_fingerprints,
)
from rat.prompting import (
    edit_prompt_from_plan,
)
from rat.optimal_stopping import rung0_bypass_tiers
from rat.quota_screen import quota_floor_reason
from rat.resource_policy import classify_task
from rat import subchat
from rat.runlog import read_entries
from rat.store import SessionTurn, WakeupState, WorkspaceStore, project_slug
from rat.token_diet import is_diet_bypassed
from rat.verifier import verify_result
from rat.vitals import is_correction
from rat.warm_pool import WarmProcessPool
from rat.worktree import (
    TaskWorktree, cleanup_worktree, create_worktree, diff_between, has_commit, repo_toplevel, snapshot_tree,
)

from rat import turn_adapter, turn_log
from rat.turn_flow import run_flow
from rat.reset_log import append_reset
from rat.turn_log import plain_stdout_fallback as _plain_stdout_fallback
from rat.docx_check import docx_stamps
from rat.escalation import escalate_local
from rat.turn_record import record_turn, refresh_rolling_summary
from rat.turn_verify import verify_outcome
from rat.turn_plan import apply_ladder, build_exec_kwargs, check_budget, ladder_offer
from rat.turn_context import prepare_turn_context, record_diet_events, settle_conversation, sticky_lane  # noqa: E402
from rat.turn_budget import (  # noqa: E402  (re-exported: tests and shells import these from here)
    FailStreaks,
    claude_default_effort,  # noqa: F401  (re-exported: rat.engine.claude_default_effort)
    claude_default_model,  # noqa: F401  (re-exported: rat.engine.claude_default_model)
    stopped_by_rat,
)


class WakeupEngine:
    """Single headless engine powering both `wakeup` CLI subcommands and 2-pane TUI."""

    def __init__(self, cfg: WakeupConfig | None = None, store: WorkspaceStore | None = None) -> None:
        self.cfg = cfg or load_config()
        self.store = store or WorkspaceStore(self.cfg)
        self.warm_pool = WarmProcessPool()
        self._router: LearnedRouter | None = None
        self._fail_streaks = FailStreaks(self.cfg.state_dir / "fail_streaks.json")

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
        require_worktree: bool = False,
        snapshot_hint: str | None = None,
        on_route=None,
        record_workdir: Path | None = None,
    ) -> TurnOutcome:
        if budget is not None:
            b = budget
        else:
            meta_tier = str((call_meta or {}).get("logged_tier") or (call_meta or {}).get("task_tier") or "routine")
            cap_tok, cap_calls = default_turn_caps(mode, meta_tier)
            b = Budget(
                max_steps=10,
                max_seconds=turn_seconds(mode, meta_tier, self.cfg.default_timeout),
                turn_token_cap=cap_tok,
                max_model_calls=cap_calls,
            )
        task_id = f"rat-{agent}-{uuid.uuid4().hex[:6]}"
        # a subfolder of a repo has no .git of its own: isolate from the repo root and run in the same subfolder
        top = repo_toplevel(workdir) if use_worktree else None
        if top is not None and not require_worktree and has_commit(top) is False:
            # A fresh `git init` has nothing to branch a worktree from: a one-shot run works in the folder, as it
            # does outside git. A chat turn that asked for isolation (/bg) gets create_worktree's explanation.
            warn("worktree: %s has no commit yet, running in the folder itself", top)
            top = None
        wt = create_worktree(top, task_id) if top is not None else None
        run_dir = workdir
        if wt is not None:
            run_dir = wt.path / Path(os.path.relpath(workdir.resolve(), top.resolve()))
            run_dir.mkdir(parents=True, exist_ok=True)
        self.cfg.raw_dir.mkdir(parents=True, exist_ok=True)
        preserved_wt = False

        try:
            eff_tier = str((call_meta or {}).get("logged_tier") or (call_meta or {}).get("task_tier") or "") or None
            eff_model, effort = turn_adapter.resolve_model_effort(
                self.cfg, agent, model, effort, self._cheap_agy_model, task_tier=eff_tier,
            )
            if on_route is not None:
                on_route(agent, eff_model or "")
            adp, eff_conv_id = turn_adapter.build_adapter(agent, eff_model, effort, conversation_id, mode, lean_mode, get_adapter)
            # Outside a fresh worktree the tree may hold the user's own uncommitted edits: the adapter's diff is
            # against HEAD and would carry them into the verifier, the run record and the undo web reads from it.
            # `snapshot_hint` is the chat turn's own snapshot of this same folder, taken moments ago: reuse it
            # rather than add/write-tree the whole repo a second time before the agent starts.
            snap_before = (snapshot_hint or snapshot_tree(run_dir)) if wt is None else None
            meta = dict(call_meta or {})
            t0 = meta.pop("turn_started_mono", None)
            overhead_ms = max(0, round((time.monotonic() - float(t0)) * 1000)) if t0 is not None else None
            res, cache_read_tok = turn_adapter.call_adapter(
                self.warm_pool, adp, agent, prompt, run_dir, b, warm_key=warm_key, effort=effort, mode=mode,
                lean_mode=lean_mode, conv_id=eff_conv_id, on_delta=on_delta, base_ctx_tokens=base_ctx_tokens,
                on_progress=on_progress, on_tool=on_tool, on_step=on_step, cancel_event=cancel_event,
                steer_queue=steer_queue,
            )
            snap_after = snapshot_tree(run_dir) if snap_before else None
            if snap_before and snap_after:
                res = replace(res, diff=diff_between(run_dir, snap_before, snap_after))
            if cache_read_tok > 0:
                self.store.record_diet_savings(diet_state or self.store.load_state(), "cache_read_tokens", cache_read_tok)
            verdict = verify_result(res, prompt=prompt)
            resp_text = (
                res.response_text
                if res.response_text
                else ("\n".join(res.reported_claims) if res.reported_claims else _plain_stdout_fallback(res.stdout))
            )

            raw_out = turn_log.log_agent_call(
                self.cfg, self.store, task_id=task_id, agent=agent, prompt=prompt,
                workdir=record_workdir or workdir,  # a /tree step runs in its own worktree: record it by its project
                res=res,
                verdict=verdict, resp_text=resp_text, budget=b, eff_model=eff_model, meta=meta,
                effort=effort, overhead_ms=overhead_ms,
            )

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
                model=eff_model or "",
                effort=effort or "",
                route_reason=str((call_meta or {}).get("route_reason", "")),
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
        try:
            self.choose_agent(prompt, preferred=editor)
        except (RuntimeError, ValueError) as exc:
            # Planning first and finding the editor missing afterwards spent the planner's quota for nothing.
            raise RuntimeError(f"/split can't hand the plan to `{editor}`: {exc} Nothing was planned.") from exc
        plan = self.execute_chat_turn(prompt, workdir, chat_id, state, pinned_agent=planner, mode="plan", **kwargs)
        if plan.result.exit_code != 0 or not plan.response_text.strip():
            return plan
        return self.execute_chat_turn(
            edit_prompt_from_plan(prompt, plan.response_text), workdir, chat_id, state,
            pinned_agent=editor, mode="build", **kwargs,
        )

    def execute_chat_turn(self, prompt: str, workdir: Path, *args, **kwargs) -> TurnOutcome:
        """A whole chat turn along the turn graph (turn_flow); every process started gets the project's .env."""
        chat_id = str(args[0] if args else kwargs.get("chat_id") or "default")
        # `rat job run` inside this turn reports back to this chat (RAT_JOB_* in every spawn's environment).
        with envfile.use_project(workdir), jobs.for_chat(self.cfg.state_dir, workdir, chat_id):
            return run_flow(self, prompt, workdir, args, kwargs)

    def _ladder_turns(self) -> dict[str, tuple[model_ladder.LadderPlan, str]]:
        """Per chat: the ladder plan of its last primary turn and that turn's prompt (check-fix retries reuse them)."""
        d = getattr(self, "_ladder_turn_map", None)
        if d is None:
            d = self._ladder_turn_map = {}
        return d

    def _ladder_plan(self, prompt: str, workdir: Path, chat_id: str, chat_key: str, pinned_agent: str | None,
                     model: str | None, role: str, lean: bool, downgraded: bool,
                     recent_turns=(), ordered: bool = False) -> model_ladder.LadderPlan | None:
        """The model-ladder rung for this turn, or None when the ladder does not apply.

        A primary turn plans afresh; a ladder climb (`escalation`) plans from the rung it just kept; a check-fix retry
        or an order's next step stays on the last turn's rung; a budget downgrade or any other role leaves the ladder out. A primary turn on a
        new topic drops the kept rung; an order (`ordered`) is never a new topic."""
        turns = self._ladder_turns()
        if role in ("check_fix", "go_on", "continue"):
            prev = turns.get(chat_key)
            if prev is not None or role != "continue":
                return prev[0] if prev is not None else None
        if role not in ("primary", "escalation", "continue") or lean:
            return None
        if downgraded:
            turns.pop(chat_key, None)
            return None
        try:
            settings = model_ladder.load_ladder(self.store, workdir, chat_id)
            if role == "primary" and settings.kept_rung is not None and recent_turns and prompt and not ordered:
                if assess_topic_shift(prompt, list(recent_turns)).shifted:
                    model_ladder.forget_rung(self.store, workdir, chat_id)
                    settings = replace(settings, kept_rung=None)
        except OSError:
            settings = model_ladder.LadderSettings()
        bypass_tiers: set[str] = set()
        if settings.enabled and settings.profile == "small":
            try:
                bypass_tiers = rung0_bypass_tiers(read_entries(self.cfg.runlog_file, last=500))
            except OSError:
                bypass_tiers = set()
        before = list(recent_turns or ())
        plan = model_ladder.plan_turn(
            settings,
            size_of(prompt, before),
            pinned_agent,
            model,
            bypass_tiers=bypass_tiers,
            climbed=has_climbed(prompt, before),
        )
        if plan is not None and not any(r.name == plan.lane and r.available for r in self.probe_runtimes()):
            # Every rung is an agy model: without agy the ladder pinned a lane that is not there and every turn
            # failed with "not found on PATH". The turn routes as if the ladder were off.
            warn("ladder: %s is not installed, routing this turn without the ladder", plan.lane)
            plan = None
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

    def _no_go_on(self, workdir: Path, chat_id: str, lane: str, model: str | None, bypass_budget: bool = False) -> str:
        """Why a go-on order may not make another call now: the quota floor or the chat budget; "" when it may."""
        if why := quota_floor_reason(self, lane, model):
            return why
        if bypass_budget:
            return ""
        if usd_cap_reason(self.store, self.store._read_state()):
            return "the spending cap is reached"
        budget = evaluate_chat_budget(self.store, workdir, chat_id, engine=self, lane=lane, model=model)
        asks = budget.level == "exceeded" and budget.on_exceed == "ask"  # the shell would ask before the next message
        return "the chat budget is used up" if budget.blocked or asks else ""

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
        on_switch=None,
        on_route=None,
        on_continue=None,
        cancel_event=None,
        steer_queue=None,
        bypass_diet: bool = False,
        bypass_budget: bool = False,
        lean: bool = False,
        role: str = "primary",
        turn_start: str | None = None,
        on_node=None,
        repairs: bool = False,
        route_text: str = "",
        saved_as: str = "",
    ) -> TurnOutcome:
        """One attempt of a turn. In a go-on order RAT writes the prompt: `route_text`, the user's request, stands for
        it where the work is judged (lane, tier, routing log, learned skill), and `saved_as` in the saved turn."""
        t0 = turn_log.consume_turn_start()
        if t0 is None and role == "primary":
            t0 = time.monotonic()
        request = route_text or prompt
        # The "before" snapshot only has to exist before the agent starts, so it runs while the route and prompt
        # are prepared. Nothing in between touches the working tree.
        snap_pool = ThreadPoolExecutor(max_workers=1)
        snap_future = snap_pool.submit(snapshot_tree, workdir)
        snap_pool.shutdown(wait=False)
        docx_before = docx_stamps(workdir)
        all_turns = self.store.load_turns(workdir, chat_id=chat_id)
        profile = subchat.profile_for(self.store, workdir, chat_id)
        recent_turns = all_turns[-profile.recent_window:]
        eff_bypass = is_diet_bypassed(state, bypass_turn=bypass_diet)
        chat_key = f"{project_slug(workdir.resolve())}:{chat_id}"
        decision, model, ladder_plan = self._plan_route(
            request, workdir, chat_id, state, chat_key, pinned_agent, model, recent_turns,
            bypass_budget=bypass_budget, lean=lean, role=role, ordered=bool(route_text),
        )
        agent = decision.agent
        tc = prepare_turn_context(
            self.store, self.warm_pool, workdir, chat_id, state, chat_key, prompt, mode, decision,
            all_turns, recent_turns, profile, self.assess_chat_health(recent_turns, lane=agent),
            lean=lean, eff_bypass=eff_bypass, ladder_plan=ladder_plan, role=role, model=model or "",
            topic=saved_as,
        )
        conv_id, ctx_decision, full_prompt = tc.conv_id, tc.ctx_decision, tc.full_prompt
        proj_instructions = tc.proj_instructions

        snapshot_before = snap_future.result()
        turn_id = uuid.uuid4().hex[:12]
        exec_kw = build_exec_kwargs(
            agent=agent, full_prompt=full_prompt, workdir=workdir, model=model, use_worktree=use_worktree,
            conv_id=conv_id, decision=decision, tc=tc, ladder_plan=ladder_plan, ctx_decision=ctx_decision,
            turn_id=turn_id, role=role, mode=mode, effort=effort, state=state,
            warm_key=chat_key, default_timeout=self.cfg.default_timeout, on_delta=on_delta,
            on_progress=on_progress, on_tool=on_tool, on_step=on_step, on_route=on_route, cancel_event=cancel_event,
            steer_queue=steer_queue, user_prompt=request,
        )
        if not use_worktree:
            exec_kw["snapshot_hint"] = snapshot_before
        if t0 is not None:
            exec_kw["call_meta"] = {**(exec_kw.get("call_meta") or {}), "turn_started_mono": t0}
        outcome = self.execute_once(**exec_kw)

        cancelled = bool(cancel_event is not None and cancel_event.is_set())
        esc = escalate_local(
            self, outcome, agent, decision, prompt, workdir, chat_id, state, chat_key, mode, tc,
            recent_turns=recent_turns, history_chars=profile.history_chars, turn_id=turn_id, cancelled=cancelled,
            auto_escalate=auto_escalate, effort=effort, on_delta=on_delta, on_tool=on_tool, cancel_event=cancel_event,
            on_switch=on_switch,
        )
        outcome, agent, ep_label, ep_note, escalated_from = esc.outcome, esc.agent, esc.label, esc.note, esc.escalated_from

        outcome = replace(outcome, route_row=dict(
            turn_id=turn_id, prompt=request, intent=classify_intent(request),
            route_agent=decision.agent, route_reason=decision.reason, triaged_local=decision.triaged_local,
            epistemic_label=ep_label, escalated=escalated_from is not None, final_agent=agent,
            completed=outcome.result.exit_code == 0 and outcome.verdict.status != "rejected",
            notes=tuple(getattr(decision, "policy_notes", ()) or ()),
        ))

        return self._finish_turn(
            outcome, request, workdir, chat_id, state, chat_key, agent, decision, tc, ladder_plan,
            snapshot_before, all_turns, conv_id, proj_instructions, ctx_decision, ep_label, ep_note,
            escalated_from, cancelled=cancelled, lean=lean, mode=mode, extract_state=extract_state, role=role,
            turn_start=turn_start, cancel_event=cancel_event, on_node=on_node, repairs=repairs, saved_as=saved_as,
            docx_before=docx_before,
        )

    def _plan_route(self, prompt, workdir, chat_id, state, chat_key, pinned_agent, model, recent_turns,
                    *, bypass_budget: bool, lean: bool, role: str, ordered: bool = False):
        """Budget check, model-ladder rung, correction learning and the lane choice: (decision, model, ladder_plan)."""
        bv = check_budget(
            self.store, workdir, chat_id, self, prompt, pinned_agent, model,
            bypass_budget=bypass_budget, lean=lean, role=role, state=state,
        )
        pinned_agent, downgraded = bv.pinned_agent, bv.downgraded
        if downgraded:
            model = None  # it belongs to the lane that is short of quota, and could draw on that quota from here too
        ladder_plan = self._ladder_plan(prompt, workdir, chat_id, chat_key, pinned_agent, model, role, lean, downgraded,
                                        recent_turns, ordered)
        pinned_agent, model = apply_ladder(pinned_agent, model, ladder_plan)
        corrects = role == "primary" and not lean and not ordered and prompt and is_correction(prompt)
        if corrects and self.router.mode() != "order":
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
        return decision, model, ladder_plan

    def _log_routes(self, attempts: list[tuple[dict, bool]], end: str) -> None:
        """Append the routing rows of a turn that ended as `end`. Best effort."""
        try:
            append_turn(self.cfg.routing_file, attempts, end)
        except OSError:
            pass  # routing log is best-effort; never fail a turn over it

    def _finish_turn(self, outcome, prompt, workdir, chat_id, state, chat_key, agent, decision, tc, ladder_plan,
                     snapshot_before, all_turns, conv_id, proj_instructions, ctx_decision, ep_label, ep_note,
                     escalated_from, *, cancelled: bool, lean: bool, mode: str, extract_state: bool,
                     role: str = "primary", turn_start: str | None = None, cancel_event=None,
                     on_node=None, repairs: bool = False, saved_as: str = "",
                     docx_before: dict[str, tuple[int, int]] | None = None) -> TurnOutcome:
        """Verify, offer a ladder climb, learn, settle the conversation and record the turn."""
        outcome = verify_outcome(
            self.store, workdir, outcome, agent, mode, snapshot_before,
            cancelled=cancelled, timeout=float(self.cfg.default_timeout), turn_start=turn_start, cancel_event=cancel_event,
            on_node=on_node, repairs=repairs, docx_before=docx_before,
        )
        cancelled = cancelled or outcome.check_note == "cancelled"
        reply, name = chat_name.take(outcome.response_text)
        if reply != outcome.response_text:
            outcome = replace(outcome, response_text=reply)
        if name and chat_name.is_placeholder(self.store.saved_title(workdir, chat_id),
                                             all_turns[0].prompt if all_turns else saved_as or prompt):
            self.store.rename_chat(workdir, chat_id, name)

        if ladder_plan is not None and not cancelled:
            original = self._ladder_turns().get(chat_key, (ladder_plan, prompt))[1]
            offer = ladder_offer(ladder_plan, original, outcome)
            if offer is not None:
                outcome = replace(outcome, ladder_offer=offer)

        if not cancelled:
            self._learn_from_turn(decision, agent, escalated_from, outcome, prompt, chat_key)

        settle_conversation(
            self.store, workdir, state, chat_id, chat_key, agent, outcome,
            conv_id=conv_id, cancelled=cancelled, lean=lean, fail_streaks=self._fail_streaks,
            on_reset=lambda why: append_reset(
                self.cfg.resets_file, task_id=outcome.task_id, agent=agent, chat_key=chat_key, reason=why),
            ledger_state_block=tc.ledger_state_block, proj_instructions=proj_instructions, r_hits=tc.r_hits,
            role=role,
        )
        if not cancelled:
            if tc.is_stateful:
                self.store.set_synced_turn_count(workdir, agent, len(all_turns) + 1, state, chat_id=chat_id)
            record_diet_events(self.store, state, tc, lean_mode_on=getattr(state, "lean_mode", True))

        ledger_added = record_turn(
            self.store, self.cfg.local_model, workdir, chat_id, saved_as or prompt, outcome, tc.breakdown,
            cancelled=cancelled, extract_state=extract_state, request=prompt, fresh_thread=(tc.conv_id is None),
        )
        if cancelled:
            return outcome

        # replace(), not a fresh TurnOutcome: check, worktree_path/branch and ladder_offer must survive to the caller.
        return replace(
            outcome,
            epistemic_label=ep_label,
            epistemic_note=ep_note,
            escalated_from=escalated_from,
            ledger_added=ledger_added,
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
        if stopped_by_rat(outcome.result.stopped_reason):  # RAT stopped it (cap, loop guard): says nothing about the lane
            return
        if outcome.rules_error or outcome.check_note and outcome.result.exit_code == 0:  # files changed and nothing checked them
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
        refresh_rolling_summary(self.store, self.cfg.local_model, workdir, chat_id)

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
        cancel_event=None,
    ) -> tuple[list[TurnOutcome], TurnOutcome]:
        completed = 0
        lock = threading.Lock()
        total = len(agents)
        crashes: dict[str, str] = {}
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
                    # Claude reports DONE with no text before each later tool call.
                    clean = next(iter((summary or detail or verb).strip().splitlines()), "")[:64]
                    if not clean:
                        return
                    on_event({"phase": "running", "lane": agent, "laneStatus": "running", "detail": f"{agent}: {clean}", "completedLanes": completed, "totalLanes": total})
            try:
                outcome = self.execute_once(agent, prompt, workdir, budget, model, True, False, None, False,
                                            effort=effort, mode=mode, on_progress=progress, on_tool=tool, on_step=step,
                                            cancel_event=cancel_event, require_worktree=True)
            except Exception as exc:  # one lane crashing must not discard the other lanes' finished work
                warn("race: lane %s crashed: %s", agent, exc)
                why = (str(exc).strip().splitlines() or [type(exc).__name__])[0][:160]
                with lock:
                    completed += 1
                    done = completed
                    crashes[agent] = why
                if on_event:
                    on_event({"phase": "verifying" if done >= total else "running", "lane": agent, "laneStatus": "error",
                              "detail": f"{agent}: crashed ({why})", "completedLanes": done, "totalLanes": total})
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
            raise RuntimeError("every race lane crashed: " + "; ".join(f"{a}: {crashes.get(a, '?')}" for a in agents))
        winner = max(outcomes, key=score_candidate)
        if on_event:
            on_event({"phase": "verifying", "detail": "scoring verified candidates", "completedLanes": total, "totalLanes": total})
        for o in outcomes:
            if o is not winner and o.worktree_path is not None and o.worktree_branch is not None:
                cleanup_worktree(TaskWorktree(workdir, o.worktree_path, o.worktree_branch))
        return outcomes, winner
