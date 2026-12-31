"""Shared execution application services for RAT clients."""
from __future__ import annotations

import json
import os
import sys
import threading
from dataclasses import asdict
from pathlib import Path
from typing import Any

from rat.architect import maybe_run_architect_turn
from rat.config import load_config
from rat.engine import WakeupEngine
from rat.execution_contracts import ExecutionEvent, ExecutionRequest, ExecutionResponse, EventHandler
from rat.outcomes import TurnOutcome
from rat.token_diet import expand_surgical_attachments, is_diet_bypassed


def serialize_outcome(outcome: TurnOutcome) -> dict[str, Any]:
    result = outcome.result
    return {
        "task_id": outcome.task_id,
        "agent": result.agent_name,
        "version": result.agent_version,
        "verdict": outcome.verdict.status,
        "exit_code": result.exit_code,
        "seconds": round(float(result.wall_seconds), 2),
        "tokens": result.tokens,
        "response": (outcome.response_text or "")[:12000],
        "diff": (result.diff or "")[:16000],
        "unsupported_claims": list(outcome.verdict.unsupported_claims),
        "worktree_path": str(outcome.worktree_path) if outcome.worktree_path else None,
        "worktree_branch": outcome.worktree_branch,
        "end": outcome.flow.end if outcome.flow else None,
        "end_reason": outcome.flow.reason if outcome.flow else None,
        "path": [asdict(s) for s in outcome.flow.path] if outcome.flow else [],
    }


class RatApplication:
    """One dispatch point for chat turns, single-agent tasks and multi-agent races."""

    def __init__(self, engine: WakeupEngine) -> None:
        self.engine = engine

    @staticmethod
    def _emit(handler: EventHandler | None, event_type: str, **data: Any) -> None:
        if handler is not None:
            handler(ExecutionEvent(event_type, data))

    def execute(self, request: ExecutionRequest, on_event: EventHandler | None = None) -> ExecutionResponse:
        request.validate()
        workdir = request.workdir.expanduser().resolve()
        if not workdir.is_dir():
            raise ValueError(f"Workspace does not exist: {workdir}")
        if request.operation == "chat_turn":
            return self._execute_chat_turn(request, workdir, on_event)
        prompt = request.prompt
        if request.expand_attachments:
            state = self.engine.store.load_state()
            effective_bypass = is_diet_bypassed(state, bypass_turn=request.bypass_diet)
            expanded = expand_surgical_attachments(prompt, workdir, bypass_diet=effective_bypass)
            prompt = expanded.expanded_prompt
            if not effective_bypass:
                for event in expanded.events or ():
                    try:
                        self.engine.store.record_diet_event(
                            state, category=str(event.get("category") or "slice_saved_tokens"),
                            strategy=str(event.get("strategy") or "code_slice"),
                            label=str(event.get("label") or "attachment"),
                            original_tokens=int(event.get("original_tokens") or 0),
                            compressed_tokens=int(event.get("compressed_tokens") or 0),
                            saved_tokens=int(event.get("saved_tokens") or 0),
                            language=str(event.get("language") or ""),
                            preview_note=str(event.get("preview_note") or ""),
                        )
                    except Exception as exc:
                        from rat.log import warn
                        warn("rat.application: %s", exc, once="rat.application:77")
                        pass
        if request.operation == "single":
            decision = self.engine.choose_agent(prompt=prompt, preferred=request.pinned_agent)
            self._emit(on_event, "progress", phase="running", lane=decision.agent,
                       laneStatus="running", detail=f"running {decision.agent}",
                       completedLanes=0, totalLanes=1)
            outcome = self.engine.execute_once(
                decision.agent, prompt, workdir, model=request.model,
                use_worktree=request.use_worktree, triaged_local=decision.triaged_local,
                effort=request.effort, mode=request.mode,
                on_progress=lambda tokens, exact, step: self._emit(on_event, "progress", phase="running", lane=decision.agent, laneStatus="running", detail=f"{decision.agent}: {tokens} tokens", completedLanes=0, totalLanes=1),
                on_tool=lambda step, verb, detail, tokens, exact, elapsed: self._emit(on_event, "progress", phase="running", lane=decision.agent, laneStatus="running", detail=f"{decision.agent}: {verb} {detail}".strip(), completedLanes=0, totalLanes=1),
                on_step=lambda step_id, verb, summary, detail, status, tokens, exact, elapsed: self._emit(on_event, "progress", phase="running", lane=decision.agent, laneStatus="running", detail=f"{decision.agent}: {_first_line(summary, detail, verb)}", completedLanes=0, totalLanes=1),
            )
            outcomes = [outcome]
            winner = outcome
            operation = "single"
        else:
            outcomes, winner = self.engine.execute_race(
                list(request.race_agents), prompt, workdir,
                on_event=lambda event: self._emit(on_event, "progress", **event),
                model=request.model, effort=request.effort, mode=request.mode, cancel_event=request.cancel_event,
            )
            operation = "race"
        payload = self._serialize_legacy_result(operation, outcomes, winner)
        return ExecutionResponse(operation, True, payload, native_result=(outcomes, winner))

    def _execute_chat_turn(self, request: ExecutionRequest, workdir: Path,
                           on_event: EventHandler | None) -> ExecutionResponse:
        def delta(text: str) -> None:
            self._emit(on_event, "delta", text=text)
        def progress(tokens: int, exact: bool, step: int) -> None:
            self._emit(on_event, "progress", tokens=tokens, exact=exact, step=step)
        def tool(step: int, verb: str, detail: str, tokens: int, exact: bool, elapsed: float,
                 ins: int = 0, dels: int = 0) -> None:
            self._emit(on_event, "tool", step=step, verb=verb, detail=detail,
                       tokens=tokens, exact=exact, elapsed=elapsed, ins=ins, dels=dels)
        def step(step_id: int, verb: str, summary: str, detail: str, status: str,
                 tokens: int, exact: bool, elapsed: float) -> None:
            self._emit(on_event, "step", step_id=step_id, verb=verb, summary=summary,
                       detail=detail, status=status, tokens=tokens, exact=exact, elapsed=elapsed)
        def switch(old: str, new: str, model: str | None = None, reason: str = "") -> None:
            self._emit(on_event, "switch", old=old, new=new, model=model, reason=reason)
        def route(agent: str, model: str = "") -> None:
            self._emit(on_event, "route", agent=agent, model=model)
        def auto_continue(round_num: int, limit: int, why: str = "hit turn cap") -> None:
            self._emit(on_event, "auto_continue", round=round_num, limit=limit, why=why)
        def node(name: str) -> None:
            self._emit(on_event, "node", node=name)
        callbacks = dict(
            on_delta=delta, on_progress=progress, on_tool=tool,
            on_step=step, on_switch=switch, on_route=route,
            on_continue=auto_continue, on_node=node,
        )
        turn_fn = self.engine.execute_chat_turn
        extra_kw: dict[str, Any] = {}
        if request.steer_queue is not None:
            extra_kw["steer_queue"] = request.steer_queue
        if request.bypass_budget:
            extra_kw["bypass_budget"] = True
        if request.split:
            from functools import partial
            turn_fn = partial(self.engine.execute_split, planner=request.split[0], editor=request.split[1])
        else:
            arch_out = maybe_run_architect_turn(
                self.engine, request, workdir, callbacks=callbacks, extra_kw=extra_kw,
            )
            if arch_out is not None:
                return ExecutionResponse(
                    "chat_turn", True,
                    {"outcome": serialize_outcome(arch_out), "chat_id": request.chat_id},
                    native_result=arch_out,
                )
        outcome = turn_fn(
            request.prompt, workdir, request.chat_id, request.state,
            pinned_agent=request.pinned_agent, model=request.model, effort=request.effort,
            mode=request.mode, use_worktree=request.use_worktree, bypass_diet=request.bypass_diet,
            cancel_event=request.cancel_event, **callbacks, **extra_kw,
        )
        return ExecutionResponse("chat_turn", True, {"outcome": serialize_outcome(outcome),
                                  "chat_id": request.chat_id}, native_result=outcome)

    @staticmethod
    def _serialize_legacy_result(operation: str, outcomes: list[TurnOutcome],
                                  winner: TurnOutcome) -> dict[str, Any]:
        winner_data = serialize_outcome(winner)
        winner_data["is_winner"] = True
        candidates = []
        for outcome in outcomes:
            item = serialize_outcome(outcome)
            item["is_winner"] = outcome.task_id == winner.task_id
            candidates.append(item)
        return {
            "schema": "rat.execution/1",
            "ok": True,
            "available": True,
            "mode": "race" if operation == "race" else "single",
            "winner": winner_data,
            "candidates": candidates,
            "case_report": {
                "case_id": winner.task_id,
                "status": "solved" if winner.result.exit_code == 0 else "failed",
                "answer": winner_data["response"] or "(no output)",
                "claims": [],
                "cost": {"tokens": int(winner.result.tokens or 0),
                         "seconds": winner_data["seconds"],
                         "agents": [{"name": item["agent"], "version": item["version"] or "cli"}
                                    for item in candidates]},
                "verifier_verdict": {"status": winner.verdict.status,
                                     "unsupported_claims": winner_data["unsupported_claims"]},
            },
        }


def _first_line(*texts: str) -> str:
    """The first line of the first non-empty text, for a progress line. A step that only closes the previous one
    has no text at all, and `"".splitlines()[0]` ended every local chat run with two tool calls in an IndexError."""
    for text in texts:
        lines = (text or "").strip().splitlines()
        if lines:
            return lines[0][:64]
    return ""


def chat_output(winner) -> tuple[dict, int]:
    """The Web Desk chat answer for a finished local run, and the exit code for it.

    A failed run is an error, also when the agent printed its failure as text ("Authentication error · ... isn't
    signed in" streamed as a normal reply). A run rat stopped is not: a cap stop or a loop-guard stop, or a cancel
    (exit 130), is a reply marked `stopped`, with whatever the agent had said so far."""
    res = winner.result
    reason = getattr(res, "stopped_reason", "") or ""
    stopped = "cancelled" if res.exit_code == 130 and not reason else reason
    if res.exit_code != 0 and stopped not in ("turn_cap", "loop_guard", "cancelled"):
        from rat.verifier import describe_exit  # noqa: PLC0415

        text = (winner.response_text or "").strip()
        err_lines = [ln.strip() for ln in (res.stderr or "").splitlines() if ln.strip()]
        why = text[:2000] if text else (err_lines[-1][:300] if err_lines else describe_exit(res.exit_code))
        return {"ok": False, "agent": res.agent_name, "error": why}, 1
    output = {"ok": True, "agent": res.agent_name, "version": res.agent_version or "cli",
              "response": winner.response_text or "",  # whole: a silent cut at 12k lost long answers
              "tokens": int(res.tokens or 0)}
    if stopped:
        output["stopped"] = stopped
        output["stoppedDetail"] = (getattr(res, "stopped_detail", "") or "") if stopped != "cancelled" else ""
    return output, 0


def _workdir(payload: dict) -> Path:
    """Where the run works: the project the server names (resolved as the Desk's routes resolve it), or an explicit
    folder. Neither is a ValueError: "." was the server's own folder, the RAT checkout."""
    project = payload.get("project")
    if isinstance(project, str) and project.strip():
        from rat.board import desk_folder
        from rat.store import WorkspaceStore
        store = WorkspaceStore(load_config())
        return desk_folder(store, store.load_state(), project)
    if payload.get("workdir"):
        return Path(str(payload["workdir"]))
    from rat.board import NO_PROJECT
    raise ValueError(NO_PROJECT)


def main() -> int:
    """Process adapter for the existing Express bridge; stdout is a versioned event stream plus final JSON."""
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        race_agents = tuple(payload.get("raceAgents") or ())
        operation = "race" if len(race_agents) >= 2 else "single"
        request = ExecutionRequest(
            operation=operation, prompt=str(payload.get("prompt") or ""),
            workdir=_workdir(payload), pinned_agent=payload.get("agent"),
            race_agents=race_agents, model=payload.get("model"),
            effort=(str(payload.get("effort")) if payload.get("effort") else (None if payload.get("format") == "chat" else "medium")),
            mode=str(payload.get("mode") or "build"),
            bypass_diet=bool(payload.get("bypassDiet", False)),
            use_worktree=bool(payload.get("useWorktree", True)),
            expand_attachments=bool(payload.get("expandAttachments", True)),
        )
        event_lock = threading.Lock()
        def emit(event: ExecutionEvent) -> None:
            if os.environ.get("RAT_EMIT_EVENTS") == "1":
                with event_lock:
                    print("__RAT_EVENT__" + json.dumps(event.to_dict(), ensure_ascii=False), flush=True)
        response = RatApplication(WakeupEngine(load_config())).execute(request, on_event=emit)
        if payload.get("format") == "chat":
            _outcomes, winner = response.native_result
            output, code = chat_output(winner)
            if code:
                print(json.dumps(output, ensure_ascii=False), flush=True)
                return code
        else:
            output = response.to_dict()
        print(json.dumps(output, ensure_ascii=False), flush=True)
        return 0
    except Exception as exc:
        print(json.dumps({"schema": "rat.execution/1", "ok": False,
                          "operation": "single", "payload": {}, "error": str(exc)}, ensure_ascii=False), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
