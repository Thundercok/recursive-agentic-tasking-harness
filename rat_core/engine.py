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

from rat_core import envfile, handoff, probe
from rat_core.adapters import AgyAdapter, adapter_class, get_adapter
from rat_core.adapters.base import Budget
from rat_core.config import WakeupConfig, load_config
from rat_core.health import ChatHealth, evaluate_chat_health
from rat_core.intent import assess_local_confidence, classify_intent
from rat_core.lanes import canonical, quota_pool
from rat_core.ledger import extract_diff_events, extract_ollama_events, render_state_block
from rat_core.outcomes import HandoffOutcome, RouteDecision, RuntimeStatus, TurnOutcome, denied_dicts, score_candidate
from rat_core.log_compressor import estimate_tokens
from rat_core.prompt_cache import clear_session_fingerprints, deduplicate_history_turns
from rat_core.prompting import check_fix_prompt, edit_prompt_from_plan, build_contextual_prompt, frame_prompt, missed_turns_prompt
from rat_core.rolling_summary import fold_turns
from rat_core import subchat
from rat_core.runlog import RunLogEntry, append_entry
from rat_core.store import SessionTurn, WakeupState, WorkspaceStore, project_slug
from rat_core.token_diet import build_repo_radar, is_diet_bypassed
from rat_core.verifier import apply_check, run_check, verify_result
from rat_core.warm_pool import WarmProcessPool
from rat_core.worktree import TaskWorktree, cleanup_worktree, create_worktree, diff_between, snapshot_tree

def _lane_is_stateful(agent: str) -> bool:
    """Does this lane resume a conversation across turns? Asked of the adapter, so aliases (orch, antigravity) agree."""
    try:
        return adapter_class(agent).stateful
    except ValueError:
        return False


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


class WakeupEngine:
    """Single headless engine powering both `wakeup` CLI subcommands and 2-pane TUI."""

    def __init__(self, cfg: WakeupConfig | None = None, store: WorkspaceStore | None = None) -> None:
        self.cfg = cfg or load_config()
        self.store = store or WorkspaceStore(self.cfg)
        self.warm_pool = WarmProcessPool()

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
    ) -> RouteDecision:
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

        # Local-first: short general questions go to Ollama (0 quota); the shell may escalate if confidence is low.
        if prompt and self.cfg.auto_triage and allow_local_triage and classify_intent(prompt) == "local":
            st = by_name.get("ollama")
            if st and st.available:
                return RouteDecision("ollama", "local-first: short general question", probed, triaged_local=True)

        for name in self.cfg.default_order:
            st = by_name.get(name)
            if st and st.available and st.healthy:
                return RouteDecision(agent=name, reason=f"auto ({st.note})", runtimes=probed)

        for name in self.cfg.default_order:
            st = by_name.get(name)
            if st and st.available:
                return RouteDecision(agent=name, reason=f"fallback ({st.note})", runtimes=probed)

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
        from rat_core.adapters import DEFAULT_AGY_CHEAP_CLAUDE_MODEL, DEFAULT_AGY_CHEAP_MODEL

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
        lean_mode: bool = True,
        warm_key: str | None = None,
        diet_state: WakeupState | None = None,
    ) -> TurnOutcome:
        b = budget or Budget(max_steps=10, max_seconds=self.cfg.default_timeout, max_tokens=16000)
        task_id = f"heyrat-{agent}-{uuid.uuid4().hex[:6]}"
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
                res = adp.run(
                    prompt,
                    run_dir,
                    b,
                    on_delta=on_delta,
                    base_ctx_tokens=base_ctx_tokens,
                    on_progress=on_progress,
                    on_tool=on_tool,
                    on_step=on_step,
                    cancel_event=cancel_event,
                )
            verdict = verify_result(res, prompt=prompt)
            resp_text = (
                res.response_text
                if res.response_text
                else ("\n".join(res.reported_claims) if res.reported_claims else res.stdout.strip())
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
                out = self._execute_chat_turn(fix, workdir, *args, lean=True, **kwargs)
            return out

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
        bypass_diet: bool = False,
        lean: bool = False,
    ) -> TurnOutcome:
        all_turns = self.store.load_turns(workdir, chat_id=chat_id)
        profile = subchat.profile_for(self.store, workdir, chat_id)
        recent_turns = all_turns[-profile.recent_window:]
        eff_bypass = is_diet_bypassed(state, bypass_turn=bypass_diet)
        has_cloud_thread = any(t.agent not in ("ollama", "handoff") for t in recent_turns)
        decision = self.choose_agent(
            prompt=prompt,
            preferred=pinned_agent,
            allow_local_triage=not has_cloud_thread,
        )
        agent = decision.agent
        is_stateful = _lane_is_stateful(agent)
        conv_id = self.store.get_conversation_id(workdir, agent, state, chat_id=chat_id) if is_stateful else None
        base_ctx = self.assess_chat_health(recent_turns, lane=agent).last_tokens
        rotated_from = 0
        limit = profile.rotate_tokens
        if conv_id and not lean and agent in ("claude", "claude_code") and limit and base_ctx >= limit:
            # Start a fresh CLI chat; the else-branch below rebuilds context from rat's own turns and summary.
            self.store.clear_conversation_id(workdir, agent, state, chat_id=chat_id)
            conv_id = None
            rotated_from = base_ctx
            base_ctx = 0
        session_state = self.store.get_session_state(workdir, chat_id=chat_id)
        state_block = render_state_block(session_state, workdir.name)
        parent_id = subchat.parent_of(self.store, workdir, chat_id)
        if parent_id:
            # A subchat sees its parent's project notes, never the parent's conversation.
            parent_state = self.store.get_session_state(workdir, chat_id=parent_id)
            if not parent_state.is_empty():
                parent_block = render_state_block(parent_state, workdir.name)
                state_block = f"{parent_block}\n\n{state_block}" if not session_state.is_empty() else parent_block
        dedup_history_saved = 0
        if lean:
            # Check-fix retry: the prompt already carries the check output and diff; skip history and state.
            full_prompt = prompt
        elif conv_id:
            synced_n = self.store.get_synced_turn_count(workdir, agent, state, chat_id=chat_id)
            full_prompt = missed_turns_prompt(prompt, all_turns[synced_n:])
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
        if (
            not eff_bypass
            and getattr(state, "assist_mode", True)
            and not lean
            and os.environ.get("WAKEUP_NO_ASSIST") != "1"
            and agent != "ollama"
        ):
            radar_block, r_hits, radar_saved = build_repo_radar(prompt, workdir, recent_turns)
            radar_labels = [f"{h.rel_path}#{h.symbol}" if h.symbol else h.rel_path for h in r_hits[:2]]

        context_prompt = full_prompt
        full_prompt = frame_prompt(full_prompt, mode, radar_block=radar_block)
        turn_breakdown = _prompt_breakdown(prompt, context_prompt, radar_block, full_prompt)

        eff_conv_arg = conv_id if conv_id else ("__NEW__" if agent in ("claude", "claude_code") else None)
        snapshot_before = snapshot_tree(workdir)
        outcome = self.execute_once(
            agent=agent,
            prompt=full_prompt,
            workdir=workdir,
            model=model,
            use_worktree=use_worktree,
            conversation_id=eff_conv_arg,
            triaged_local=decision.triaged_local,
            on_delta=on_delta,
            base_ctx_tokens=base_ctx,
            on_progress=on_progress,
            effort=effort,
            mode=mode,
            on_tool=on_tool,
            on_step=on_step,
            cancel_event=cancel_event,
            lean_mode=getattr(state, "lean_mode", True),
            warm_key=f"{project_slug(workdir.resolve())}:{chat_id}" if not use_worktree else None,
            diet_state=state,
        )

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
                    c_prompt = prompt if c_conv else build_contextual_prompt(prompt, recent_turns, state_block=state_block)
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

        # Task-scoped diff: only what this turn changed, so /undo never touches earlier edits.
        snapshot_after = snapshot_tree(workdir)
        if snapshot_before and snapshot_after:
            turn_diff = diff_between(workdir, snapshot_before, snapshot_after)
            outcome = replace(outcome, result=replace(outcome.result, diff=turn_diff))

        # Project check: rat runs it itself, so "done" rests on evidence it produced, not the agent's word.
        check_cmd = self.store.get_check_cmd(workdir)
        changed = bool(outcome.result.diff.strip()) or outcome.worktree_path is not None
        if check_cmd and not cancelled and mode == "build" and changed and outcome.result.exit_code == 0:
            check = run_check(check_cmd, outcome.worktree_path or workdir, timeout=float(self.cfg.default_timeout))
            self.store.save_last_check(workdir, check)
            outcome = replace(outcome, verdict=apply_check(outcome.verdict, check), check=check)

        if outcome.result.conversation_id and _lane_is_stateful(agent):  # agent may have escalated above
            self.store.set_conversation_id(workdir, agent, outcome.result.conversation_id, state, chat_id=chat_id)
        if not cancelled and is_stateful:
            self.store.set_synced_turn_count(workdir, agent, len(all_turns) + 1, state, chat_id=chat_id)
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
                cache_read_tokens=outcome.result.cache_read_tokens or None,
                context_tokens=outcome.result.context_tokens,
                unsupported_claims=outcome.verdict.unsupported_claims,
                denied=denied_dicts(outcome),
                breakdown=turn_breakdown,
                check_passed=outcome.check.passed if outcome.check is not None else None,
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

        return TurnOutcome(
            task_id=outcome.task_id,
            result=outcome.result,
            verdict=outcome.verdict,
            raw_path=outcome.raw_path,
            response_text=outcome.response_text,
            triaged_local=outcome.triaged_local,
            epistemic_label=ep_label,
            epistemic_note=ep_note,
            escalated_from=escalated_from,
            ledger_added=len(diff_evs),
            rotated_from_tokens=rotated_from,
        )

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
    ) -> tuple[list[TurnOutcome], TurnOutcome]:
        with ThreadPoolExecutor(max_workers=len(agents)) as pool:
            futs = [
                pool.submit(self.execute_once, ag, prompt, workdir, budget, None, True, False, None, False)
                for ag in agents
            ]
            outcomes = [f.result() for f in futs]
        winner = max(outcomes, key=score_candidate)
        for o in outcomes:
            if o is not winner and o.worktree_path is not None and o.worktree_branch is not None:
                cleanup_worktree(TaskWorktree(workdir, o.worktree_path, o.worktree_branch))
        return outcomes, winner
