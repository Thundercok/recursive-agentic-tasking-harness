"""What is written after one agent call: raw output file, run-log row, AGY usage meter."""
from __future__ import annotations

import json
from pathlib import Path

from rat.adapters.base import AgentResult, Budget
from rat.config import WakeupConfig
from rat.lanes import quota_pool
from rat.log_compressor import estimate_tokens
from rat.pricing import estimate_cost, estimate_from_split, load_prices
from rat.runlog import RunLogEntry, append_entry, read_entries
from rat.store import WorkspaceStore, _replace_text
from rat.verifier import VerificationReport
from rat.worktree import BIG_DIFF_BYTES, store_diff


_TURN_START_MONO: float | None = None


def set_turn_start(mono: float) -> None:
    global _TURN_START_MONO
    _TURN_START_MONO = mono


def consume_turn_start() -> float | None:
    global _TURN_START_MONO
    val, _TURN_START_MONO = _TURN_START_MONO, None
    return val


def plain_stdout_fallback(stdout: str) -> str:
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
            or obj.get("type") in ("system", "assistant", "user", "stream_event", "result", "content_block_delta", "message_start",
                                    "thread.started", "turn.started", "turn.completed", "turn.failed", "item.started", "item.completed")
            or ("conversation_id" in obj and ("usage" in obj or "response" in obj or "result" in obj))
        ):
            return ""
    return text


def log_agent_call(
    cfg: WakeupConfig, store: WorkspaceStore, *, task_id: str, agent: str, prompt: str, workdir: Path,
    res: AgentResult, verdict: VerificationReport, resp_text: str, budget: Budget,
    eff_model: str | None, meta: dict, effort: str | None = None, overhead_ms: int | None = None,
) -> Path:
    """Write the raw file and the run-log row, meter AGY usage; return the raw file's path."""
    raw_out = cfg.raw_dir / f"{task_id}.json"
    raw_diff = res.diff or ""
    diff_file = ""
    if len(raw_diff.encode("utf-8", "surrogatepass")) > BIG_DIFF_BYTES:
        diff_file = store_diff(cfg.raw_dir, raw_diff).name
        raw_diff = ""
    payload = {
        "task_id": task_id,
        "agent": res.agent_name,
        "version": res.agent_version,
        "workdir": str(workdir),
        "task": prompt,
        "exit_code": res.exit_code,
        "stdout": res.stdout,
        "stderr": res.stderr,
        "diff": raw_diff,
        "verdict": verdict.status,
        "unsupported_claims": verdict.unsupported_claims,
    }
    if diff_file:
        payload["diff_file"] = diff_file
    # Through a temp file: GET /api/rat-core/raw reads this file while a turn may still be writing it.
    _replace_text(raw_out, json.dumps(payload, indent=2, ensure_ascii=False))
    billable = res.uncached_tokens if res.uncached_tokens is not None else res.tokens
    if billable == 0 and res.cache_read_tokens > 0:
        billable = max(1, res.cache_read_tokens // 10)
    cost_usd, cost_source = res.cost_usd, "provider" if res.cost_usd is not None else ""
    split = getattr(res, "token_split", None)
    if cost_usd is None and split is not None and res.agent_name.startswith("claude"):
        cost_usd = estimate_from_split(split, eff_model or "", read_entries(cfg.runlog_file, last=500))
        cost_source = "estimated" if cost_usd is not None else ""
    if cost_usd is None:  # the CLI billed nothing in dollars (AGY): price it from the user's table, if there is one
        cost_usd = estimate_cost(load_prices(cfg.prices_file), eff_model or "", res.agent_name, billable)
        cost_source = "table" if cost_usd is not None else ""
    reject_reason = ""
    if verdict.status == "rejected":
        if res.stopped_reason:  # RAT stopped it (cap, loop guard): the kill signal is ours, not the agent's failure
            reject_reason = f"stopped by {res.stopped_reason}: {res.stopped_detail or ''}".rstrip(": ")
        else:
            reject_reason = (verdict.summary or "").strip() or (f"exit={res.exit_code}" if res.exit_code else "rejected")
    append_entry(
        cfg.runlog_file,
        RunLogEntry(
            task_id=task_id,
            agent=res.agent_name,
            version=res.agent_version,
            budget={"max_steps": budget.max_steps, "max_seconds": budget.max_seconds, "max_tokens": budget.max_tokens},
            tokens=res.tokens,
            billable_tokens=billable if billable else None,
            seconds=res.wall_seconds,
            verdict=verdict.status,
            raw_log_paths=[str(raw_out)],
            turn_id=str(meta.get("turn_id", "")),
            role=str(meta.get("role", "primary")),
            model=eff_model or "",
            effort=effort or "",
            route_reason=str(meta.get("route_reason", "")),
            task_tier=str(meta.get("task_tier") or meta.get("logged_tier") or ""),
            quota_trust=str(meta.get("quota_trust", "")),
            token_source="actual" if res.tokens else "none",
            cost_usd=cost_usd,
            cost_source=cost_source,
            est_tokens=estimate_tokens(prompt) + estimate_tokens(resp_text),
            completed=res.exit_code == 0 and verdict.status != "rejected",
            chat_key=str(meta.get("chat_key", "")),
            context_action=str(meta.get("context_action", "")),
            context_saved_tokens=int(meta.get("context_saved_tokens", 0) or 0),
            reject_reason=reject_reason,
            input_tokens=split.input if split else None,
            output_tokens=split.output if split else None,
            cache_write_tokens=split.cache_write if split else None,
            cache_read_tokens=split.cache_read if split else None,
            tree_id=str(meta.get("tree_id", "")),
            node_id=str(meta.get("node_id", "")),
            parent_id=str(meta.get("parent_id", "")),
            overhead_ms=overhead_ms,
        ),
    )
    pool = quota_pool(agent, eff_model)
    if pool in ("agy-claude", "agy-gemini") and billable:
        if res.conversation_id:
            store.record_agy_usage(pool, billable, conversation_id=res.conversation_id)
        else:
            store.record_agy_usage(pool, billable)
    return raw_out
