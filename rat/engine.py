"""The headless engine behind the shell and the CLI: route a prompt to an agent, run the turn, record it.

Kept here: routing (`choose_agent`) and turn execution. Pieces with no engine state live in their own modules:
intent.py (local vs repo), prompting.py (what a turn sends), probe.py (installed CLIs and quota), handoff.py
(/trim, /handoff), outcomes.py (the result types).
"""
from __future__ import annotations

import os
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Literal

from rat import envfile, handoff, jobs, probe, routing
from rat.adapters import get_adapter
from rat.adapters.base import Budget
from rat.config import WakeupConfig, load_config
from rat.context_controller import (
    assess_topic_shift,
    default_turn_caps,
)
from rat.health import ChatHealth, evaluate_chat_health
from rat.intent import assess_local_confidence, classify_intent
from rat.learned_router import LearnedRouter
from rat.routing_log import append_routing
from rat.lanes import canonical
from rat import model_ladder
from rat.outcomes import HandoffOutcome, RouteDecision, RuntimeStatus, TurnOutcome, score_candidate
from rat.log import warn
from rat.prompt_cache import (
    clear_session_fingerprints,
)
from rat.prompting import (
    check_fix_prompt,
    edit_prompt_from_plan,
)
from rat.optimal_stopping import rung0_bypass_tiers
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
from rat.reset_log import append_reset
from rat.turn_log import plain_stdout_fallback as _plain_stdout_fallback
from rat.escalation import escalate_local
from rat.turn_record import record_turn, refresh_rolling_summary
from rat.turn_verify import verify_outcome
from rat.turn_plan import apply_ladder, build_exec_kwargs, check_budget, ladder_offer
from rat.turn_context import prepare_turn_context, record_diet_events, settle_conversation, sticky_lane  # noqa: E402
from rat.turn_budget import (  # noqa: E402  (re-exported: tests and shells import these from here)
    FIX_DIFF_CAP as _FIX_DIFF_CAP,
    FailStreaks,
    claude_default_effort,  # noqa: F401  (re-exported: rat.engine.claude_default_effort)
    claude_default_model,
    loop_token_budget as _loop_token_budget,
    turn_failed as _turn_failed,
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
    ) -> TurnOutcome:
        if budget is not None:
            b = budget
        else:
            meta_tier = str((call_meta or {}).get("logged_tier") or (call_meta or {}).get("task_tier") or "routine")
            cap_tok, cap_calls = default_turn_caps(mode, meta_tier)
            b = Budget(
                max_steps=10,
                max_seconds=self.cfg.default_timeout,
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
                self.cfg, self.store, task_id=task_id, agent=agent, prompt=prompt, workdir=workdir, res=res,
                verdict=verdict, resp_text=resp_text, budget=b, eff_model=eff_model, meta=dict(call_meta or {}),
                effort=effort,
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
        """A chat turn, its escalation and the project check; every process started gets the project's .env.
        When the check fails, the agent gets its output and one more turn to fix it (RAT_FIX_CHECK=0: never)."""
        chat_id = str(args[0] if args else kwargs.get("chat_id") or "default")
        # `rat job run` inside this turn reports back to this chat (RAT_JOB_* in every spawn's environment).
        with envfile.use_project(workdir), jobs.for_chat(self.cfg.state_dir, workdir, chat_id):
            out = self._execute_chat_turn(prompt, workdir, *args, **kwargs)
            out = self._climb_ladder(out, workdir, args, kwargs)
            out = self._escalate_claude_model(prompt, out, workdir, args, kwargs)
            cancel = kwargs.get("cancel_event")
            out = self._auto_continue(out, workdir, args, kwargs)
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

    def _ladder_chat_key(self, workdir: Path, args, kwargs) -> str | None:
        chat_id = args[0] if args else kwargs.get("chat_id")
        return f"{project_slug(workdir.resolve())}:{chat_id}" if chat_id else None

    def _climb_ladder(self, out: TurnOutcome, workdir: Path, args, kwargs) -> TurnOutcome:
        """The ladder saw a hard signal: rerun the task one rung up, now, without asking, and keep that rung.

        At the ceiling it only says so. The rerun is an `escalation` turn: it plans from the kept rung, carries the
        escalation mark (so it cannot climb again) and shares the primary turn's failure count."""
        offer = getattr(out, "ladder_offer", None)
        cancel = kwargs.get("cancel_event")
        if offer is None or kwargs.get("role", "primary") != "primary" or (cancel is not None and cancel.is_set()):
            return out
        notify = kwargs.get("on_switch")
        lane = out.result.agent_name
        if offer.kind == "at_ceiling":
            if notify is not None:
                pinned_model = kwargs.get("model") or (args[3] if len(args) >= 4 else None)
                limit = "the model you pinned (/model)" if pinned_model else "this chat's ceiling (/ladder top)"
                notify(lane, lane, None, f"{offer.reason} · {offer.from_label} is {limit}")
            return replace(out, ladder_offer=None)
        chat_id = str(args[0] if args else kwargs.get("chat_id") or "default")
        try:
            model_ladder.keep_rung(self.store, workdir, chat_id, offer.rung)
        except OSError:
            return out
        if notify is not None:
            notify(lane, lane, offer.label, f"{offer.from_label} → {offer.label}: {offer.reason}")
        nxt = self._execute_chat_turn(offer.prompt, workdir, *args, **{**kwargs, "role": "escalation"})
        return replace(nxt, ladder_offer=None)

    def _escalate_claude_model(self, prompt: str, out: TurnOutcome, workdir: Path, args, kwargs) -> TurnOutcome:
        """Retry a failed unpinned haiku Claude turn once on sonnet, within the loop token budget.
        Not when the ladder planned the turn: the ladder already climbs on a failed run."""
        cancel = kwargs.get("cancel_event")
        pinned_model = kwargs.get("model") or (args[3] if len(args) >= 4 else None)
        if (
            kwargs.get("role", "primary") != "primary"
            or self._ladder_chat_key(workdir, args, kwargs) in self._ladder_turns()
            or pinned_model
            or out.result.agent_name not in ("claude", "claude_code")
            or claude_default_model() != "haiku"
            or (cancel is not None and cancel.is_set())
            or (out.result.tokens or 0) >= _loop_token_budget()
            or not _turn_failed(out.result.exit_code, out.verdict.status, getattr(out.result, "stopped_reason", ""))
        ):
            return out
        notify = kwargs.get("on_switch")
        if notify is not None:
            notify(out.result.agent_name, out.result.agent_name, "sonnet", "haiku failed")
        esc_args = list(args)
        esc_kwargs = {**kwargs, "role": "escalation"}
        if len(esc_args) >= 3:
            esc_args[2] = out.result.agent_name
        else:
            esc_kwargs["pinned_agent"] = out.result.agent_name
        if len(esc_args) >= 4:
            esc_args[3] = "sonnet"
        else:
            esc_kwargs["model"] = "sonnet"
        return self._execute_chat_turn(prompt, workdir, *esc_args, **esc_kwargs)

    def _auto_continue(self, out: TurnOutcome, workdir: Path, args, kwargs) -> TurnOutcome:
        """A turn cut off at its cap resumes itself, so the user never has to type "continue".

        Up to RAT_AUTO_CONTINUE extra rounds (default 1; 0 = off), on the same thread: a cap stop keeps the
        conversation, so the round picks up where the run stopped. Stops when cancelled, when a round ends
        without the cap, or when a round makes no progress (same answer text twice)."""
        try:
            limit = max(0, int(os.environ.get("RAT_AUTO_CONTINUE", "1") or 0))
        except ValueError:
            limit = 1
        cancel = kwargs.get("cancel_event")
        on_continue = kwargs.get("on_continue")
        seen = getattr(out, "response_text", "")
        for rnd in range(1, limit + 1):
            if getattr(out.result, "stopped_reason", "") != "turn_cap" or (cancel is not None and cancel.is_set()):
                break
            if on_continue is not None:
                on_continue(rnd, limit)
            nxt = self._execute_chat_turn(model_ladder.CONTINUE_PROMPT, workdir, *args, **kwargs)
            stalled = nxt.response_text.strip() == seen.strip()
            out, seen = nxt, nxt.response_text
            if stalled:
                break
        return out

    def _ladder_turns(self) -> dict[str, tuple[model_ladder.LadderPlan, str]]:
        """Per chat: the ladder plan of its last primary turn and that turn's prompt (check-fix retries reuse them)."""
        d = getattr(self, "_ladder_turn_map", None)
        if d is None:
            d = self._ladder_turn_map = {}
        return d

    def _ladder_plan(self, prompt: str, workdir: Path, chat_id: str, chat_key: str, pinned_agent: str | None,
                     model: str | None, role: str, lean: bool, downgraded: bool,
                     recent_turns=()) -> model_ladder.LadderPlan | None:
        """The model-ladder rung for this turn, or None when the ladder does not apply.

        A primary turn plans afresh; a ladder climb (`escalation`) plans from the rung it just kept; a check-fix retry
        stays on the last turn's rung; a budget downgrade or any other role leaves the ladder out. A primary turn on a
        new topic drops the kept rung."""
        turns = self._ladder_turns()
        if role == "check_fix":
            prev = turns.get(chat_key)
            return prev[0] if prev is not None else None
        if role not in ("primary", "escalation") or lean:
            return None
        if downgraded:
            turns.pop(chat_key, None)
            return None
        try:
            settings = model_ladder.load_ladder(self.store, workdir, chat_id)
            if role == "primary" and settings.kept_rung is not None and recent_turns and prompt:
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
        plan = model_ladder.plan_turn(
            settings,
            classify_task(prompt).tier if prompt else "routine",
            pinned_agent,
            model,
            bypass_tiers=bypass_tiers,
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
            return second  # model ladder: it climbs rungs on its own lane; no switch to another lane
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
        notify = kwargs.get("on_switch")
        if notify is not None:
            notify(second.result.agent_name, lane, None, "check still failing")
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
        on_switch=None,
        on_route=None,
        on_continue=None,
        cancel_event=None,
        steer_queue=None,
        bypass_diet: bool = False,
        bypass_budget: bool = False,
        lean: bool = False,
        role: str = "primary",
    ) -> TurnOutcome:
        # The "before" snapshot only has to exist before the agent starts, so it runs while the route and prompt
        # are prepared. Nothing in between touches the working tree.
        snap_pool = ThreadPoolExecutor(max_workers=1)
        snap_future = snap_pool.submit(snapshot_tree, workdir)
        snap_pool.shutdown(wait=False)
        all_turns = self.store.load_turns(workdir, chat_id=chat_id)
        profile = subchat.profile_for(self.store, workdir, chat_id)
        recent_turns = all_turns[-profile.recent_window:]
        eff_bypass = is_diet_bypassed(state, bypass_turn=bypass_diet)
        chat_key = f"{project_slug(workdir.resolve())}:{chat_id}"
        decision, model, ladder_plan = self._plan_route(
            prompt, workdir, chat_id, state, chat_key, pinned_agent, model, recent_turns,
            bypass_budget=bypass_budget, lean=lean, role=role,
        )
        agent = decision.agent
        tc = prepare_turn_context(
            self.store, self.warm_pool, workdir, chat_id, state, chat_key, prompt, mode, decision,
            all_turns, recent_turns, profile, self.assess_chat_health(recent_turns, lane=agent),
            lean=lean, eff_bypass=eff_bypass, ladder_plan=ladder_plan, role=role, model=model or "",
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
            steer_queue=steer_queue, user_prompt=prompt,
        )
        if not use_worktree:
            exec_kw["snapshot_hint"] = snapshot_before
        outcome = self.execute_once(**exec_kw)

        cancelled = bool(cancel_event is not None and cancel_event.is_set())
        esc = escalate_local(
            self, outcome, agent, decision, prompt, workdir, chat_id, state, chat_key, mode, tc,
            recent_turns=recent_turns, history_chars=profile.history_chars, turn_id=turn_id, cancelled=cancelled,
            auto_escalate=auto_escalate, effort=effort, on_delta=on_delta, on_tool=on_tool, cancel_event=cancel_event,
            on_switch=on_switch,
        )
        outcome, agent, ep_label, ep_note, escalated_from = esc.outcome, esc.agent, esc.label, esc.note, esc.escalated_from

        self._log_route(turn_id, prompt, decision, outcome, agent, ep_label, escalated_from)

        return self._finish_turn(
            outcome, prompt, workdir, chat_id, state, chat_key, agent, decision, tc, ladder_plan,
            snapshot_before, all_turns, conv_id, proj_instructions, ctx_decision, ep_label, ep_note,
            escalated_from, cancelled=cancelled, lean=lean, mode=mode, extract_state=extract_state, role=role,
        )

    def _plan_route(self, prompt, workdir, chat_id, state, chat_key, pinned_agent, model, recent_turns,
                    *, bypass_budget: bool, lean: bool, role: str):
        """Budget check, model-ladder rung, correction learning and the lane choice: (decision, model, ladder_plan)."""
        bv = check_budget(
            self.store, workdir, chat_id, self, prompt, pinned_agent, model,
            bypass_budget=bypass_budget, lean=lean, role=role,
        )
        pinned_agent, downgraded = bv.pinned_agent, bv.downgraded
        ladder_plan = self._ladder_plan(prompt, workdir, chat_id, chat_key, pinned_agent, model, role, lean, downgraded,
                                        recent_turns)
        pinned_agent, model = apply_ladder(pinned_agent, model, ladder_plan)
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
        return decision, model, ladder_plan

    def _log_route(self, turn_id, prompt, decision, outcome, agent, ep_label, escalated_from) -> None:
        """Append the turn's routing row. Best effort."""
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

    def _finish_turn(self, outcome, prompt, workdir, chat_id, state, chat_key, agent, decision, tc, ladder_plan,
                     snapshot_before, all_turns, conv_id, proj_instructions, ctx_decision, ep_label, ep_note,
                     escalated_from, *, cancelled: bool, lean: bool, mode: str, extract_state: bool,
                     role: str = "primary") -> TurnOutcome:
        """Verify, offer a ladder climb, learn, settle the conversation and record the turn."""
        outcome = verify_outcome(
            self.store, workdir, outcome, agent, mode, snapshot_before,
            cancelled=cancelled, timeout=float(self.cfg.default_timeout),
        )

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
            self.store, self.cfg.local_model, workdir, chat_id, prompt, outcome, tc.breakdown,
            cancelled=cancelled, extract_state=extract_state,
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
        if outcome.result.stopped_reason == "turn_cap":  # RAT's own budget stopped it: says nothing about the lane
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
