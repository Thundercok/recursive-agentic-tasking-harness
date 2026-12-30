"""Per-chat token/cost budget circuit breaker, 80% dock warning, and auto-downgrade."""
from __future__ import annotations

import hashlib
import json
import os
import re
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

from rat.log import warn
from rat.jsonio import atomic_write_json, jsonl_lines
from rat.lanes import quota_pool
from rat.tokens import estimate_tokens

ExceedAction = Literal["ask", "downgrade", "block"]


class BudgetExceededError(RuntimeError):
    """Raised when a chat hits its hard token cap (`on_exceed == 'block'`)."""


@dataclass(frozen=True)
class ChatBudget:
    cap_tokens: int | None = None
    warn_pct: int = 80
    on_exceed: ExceedAction = "ask"
    downgrade_lane: str = "agy-cheap"


@dataclass(frozen=True)
class BudgetEvaluation:
    cap_tokens: int | None
    spent_tokens: int
    pct_used: float
    level: Literal["ok", "warn", "exceeded"]
    on_exceed: ExceedAction
    should_auto_downgrade: bool = False
    target_downgrade_lane: str | None = None
    blocked: bool = False
    prompt_needed: bool = False
    quota_note: str = ""
    no_cheaper_lane: bool = False  # downgrade was due, but neither the cheap lane nor ollama can run


def _budget_file(store, project_dir: Path, chat_id: str) -> Path:
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", chat_id) or "default"
    return store._project_dir(project_dir) / f"{safe}.budget.json"


def load_chat_budget(store, project_dir: Path, chat_id: str = "default") -> ChatBudget:
    fp = _budget_file(store, project_dir, chat_id)
    if not fp.is_file():
        return ChatBudget()
    try:
        d = json.loads(fp.read_text(encoding="utf-8"))
        if not isinstance(d, dict):
            return ChatBudget()
        cap = d.get("cap_tokens")
        warn_pct = int(d.get("warn_pct") or 80)
        on_exceed_raw = str(d.get("on_exceed") or "ask").strip().lower()
        on_exceed: ExceedAction = on_exceed_raw if on_exceed_raw in ("ask", "downgrade", "block") else "ask"  # type: ignore[assignment]
        lane = str(d.get("downgrade_lane") or "agy-cheap").strip() or "agy-cheap"
        return ChatBudget(
            cap_tokens=int(cap) if isinstance(cap, int) and cap > 0 else None,
            warn_pct=max(10, min(99, warn_pct)),
            on_exceed=on_exceed,
            downgrade_lane=lane,
        )
    except (OSError, ValueError, TypeError):
        return ChatBudget()


def save_chat_budget(store, project_dir: Path, chat_id: str, budget: ChatBudget) -> Path:
    fp = _budget_file(store, project_dir, chat_id)
    fp.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(fp, asdict(budget))
    return fp


def clear_chat_budget(store, project_dir: Path, chat_id: str) -> None:
    _budget_file(store, project_dir, chat_id).unlink(missing_ok=True)


def parse_token_amount(raw: str) -> int | None:
    s = raw.strip().lower().replace(",", "").replace("_", "")
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([km]?)", s)
    if not m:
        return None
    val = float(m.group(1))
    unit = m.group(2)
    mult = 1_000_000 if unit == "m" else (1_000 if unit == "k" else 1)
    res = int(round(val * mult))
    return res if res > 0 else None


# Turns RAT writes itself, with no model call behind them: the /trim and /handoff summaries and a subchat's
# result card (the subchat's own calls are counted in its own chat). /trim added 400+ tokens to a budget it was
# meant to relieve.
_NO_SPEND_AGENTS = frozenset({"trim", "handoff", "subchat"})


def _turn_tokens(t) -> int:
    if t.agent in _NO_SPEND_AGENTS:
        return 0
    if isinstance(t.tokens, int) and t.tokens > 0:
        return t.tokens
    if isinstance(t.breakdown, dict) and isinstance(t.breakdown.get("total"), int):
        return int(t.breakdown["total"])
    return estimate_tokens((t.prompt or "") + (t.response or ""))


# Chat file -> (bytes summed, where the last summed line starts, hash of that line, tokens in those bytes).
# Each turn and each /budget check summed the whole chat again; now only turns added since the last sum are read.
# The last line holds its turn's timestamp, so a chat that undo cut back and refilled no longer matches it.
_SPENT: dict[str, tuple[int, int, str, int]] = {}


def chat_spent_tokens(store, project_dir: Path, chat_id: str = "default") -> int:
    """Cumulative tokens spent across all turns in `chat_id` (actual tokens, falling back to prompt+reply est)."""
    from rat.store import _parse_turns

    fp = store._chat_file(project_dir, chat_id)
    key = str(fp)
    try:
        with fp.open("rb") as fh:
            done, last, digest, total = _SPENT.get(key, (0, 0, "", 0))
            size = fh.seek(0, 2)
            if done:
                fh.seek(last)
                if size < done or hashlib.sha1(fh.read(done - last)).hexdigest() != digest:
                    done, last, total = 0, 0, 0  # cut back or rewritten: sum it again
            fh.seek(done)
            new = fh.read()
    except OSError:
        _SPENT.pop(key, None)
        return 0
    end = new.rfind(b"\n") + 1  # a line still being written is left for the next call
    if not end:
        return total
    total += sum(_turn_tokens(t) for t in _parse_turns(jsonl_lines(new[:end].decode("utf-8", errors="ignore"))))
    last = done + new.rfind(b"\n", 0, end - 1) + 1
    done += end
    _SPENT[key] = (done, last, hashlib.sha1(new[last - (done - end) : end]).hexdigest(), total)
    return total


def cheaper_lane(engine, preferred_lane: str) -> str | None:
    """The configured cheap lane if it can run, else `ollama` if that can, else None."""
    for lane in dict.fromkeys((preferred_lane, "ollama")):
        try:
            return engine.choose_agent(preferred=lane).agent
        except Exception:
            warn("budget_guard: cheap lane %s cannot run", lane)
    return None


def resolve_downgrade_lane(engine, preferred_lane: str) -> str:
    """Pick the configured cheap lane if available, falling back to `ollama`."""
    return cheaper_lane(engine, preferred_lane) or "ollama"


def _quota_warning_for_lane(store, lane: str | None, model: str | None = None) -> str:
    if not lane or lane in ("ollama",):
        return ""
    pool = quota_pool(lane, model)
    if not pool:
        return ""
    try:
        if pool == "claude":
            h5, d7 = store.read_claude_limits()
        else:
            d7, h5 = store.effective_agy_quota(pool)
        vals = [v for v in (d7, h5) if isinstance(v, (int, float))]
        if vals and min(vals) <= 20.0:
            return f"{pool} quota low ({min(vals):.0f}% left)"
    except Exception:
        warn("budget_guard: quota read failed for pool %s", pool)
    return ""


def evaluate_chat_budget(
    store,
    project_dir: Path,
    chat_id: str,
    *,
    engine=None,
    lane: str | None = None,
    model: str | None = None,
    task_tier: str = "routine",
) -> BudgetEvaluation:
    cfg = load_chat_budget(store, project_dir, chat_id)
    spent = chat_spent_tokens(store, project_dir, chat_id)
    quota_note = _quota_warning_for_lane(store, lane, model)
    if cfg.cap_tokens is None or cfg.cap_tokens <= 0:
        return BudgetEvaluation(
            cap_tokens=None,
            spent_tokens=spent,
            pct_used=0.0,
            level="ok",
            on_exceed=cfg.on_exceed,
            quota_note=quota_note,
        )

    pct = round((spent / cfg.cap_tokens) * 100.0, 1)
    if spent >= cfg.cap_tokens:
        level: Literal["ok", "warn", "exceeded"] = "exceeded"
    elif pct >= cfg.warn_pct:
        level = "warn"
    else:
        level = "ok"

    already_cheap = lane in ("ollama", cfg.downgrade_lane)
    routine_warn_downgrade = (
        level == "warn"
        and cfg.on_exceed == "downgrade"
        and task_tier in ("light", "routine")
        and not already_cheap
    )
    exceeded_downgrade = level == "exceeded" and cfg.on_exceed == "downgrade" and not already_cheap
    should_downgrade = routine_warn_downgrade or exceeded_downgrade
    target_lane = None
    no_cheaper = False
    if should_downgrade:
        target_lane = cheaper_lane(engine, cfg.downgrade_lane) if engine is not None else cfg.downgrade_lane
        if target_lane is None:  # pinning a lane that is not installed only failed the turn with "not found"
            should_downgrade, no_cheaper = False, exceeded_downgrade

    return BudgetEvaluation(
        cap_tokens=cfg.cap_tokens,
        spent_tokens=spent,
        pct_used=pct,
        level=level,
        on_exceed=cfg.on_exceed,
        should_auto_downgrade=should_downgrade,
        target_downgrade_lane=target_lane,
        blocked=(level == "exceeded" and cfg.on_exceed == "block") or no_cheaper,
        prompt_needed=(level == "exceeded" and cfg.on_exceed == "ask"),
        quota_note=quota_note,
        no_cheaper_lane=no_cheaper,
    )


# ── The Web Desk's dollar cap (WakeupState.budget_usd) ───────────────────────────────────────────────────────────
# One cap on every turn, set from the Desk's drawer or `/budget <usd>` there. It counts the run log's `cost_usd`
# (every call: primary, escalation, check fix, /tree leaf; provider-billed, table and estimated costs alike, as the
# drawer's cost line sums them) logged since the cap was set, not the whole log: a cap set today must not be spent
# already by last month's runs. Calls of lanes with no price (agy, ollama) count 0.

# (runlog path, since) -> (inode, bytes summed, dollars in them). Each turn reads only the rows added since the last sum.
_USD: dict[tuple[str, str], tuple[int, int, float]] = {}


def _at(ts: str) -> float | None:
    from datetime import datetime, timezone

    try:
        d = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp()


def usd_spent_since(runlog: Path, since: str | None) -> float:
    """Dollars of the run log's rows stamped at or after `since` (all rows when it is None or unreadable)."""
    floor = _at(since) if since else None
    key = (str(runlog), str(since or ""))
    try:
        with runlog.open("rb") as fh:
            ino = os.fstat(fh.fileno()).st_ino
            seen_ino, done, total = _USD.get(key, (ino, 0, 0.0))
            size = fh.seek(0, 2)
            if seen_ino != ino or size < done:  # `/cost backfill` rewrote it: sum it all again
                done, total = 0, 0.0
            fh.seek(done)
            chunk = fh.read(size - done)
    except OSError:
        return 0.0
    cut = chunk.rfind(b"\n") + 1  # a row still being written is read next time
    for ln in chunk[:cut].splitlines():
        try:
            row = json.loads(ln)
        except ValueError:
            continue
        cost = row.get("cost_usd") if isinstance(row, dict) else None
        if not isinstance(cost, (int, float)) or isinstance(cost, bool) or cost <= 0:
            continue
        if floor is not None:
            at = _at(row.get("timestamp") or "")
            if at is None or at < floor:
                continue
        total += float(cost)
    _USD[key] = (ino, done + cut, total)
    return total


def usd_cap_reason(store, state) -> str:
    """Why the dollar cap refuses another call, or "" when there is no cap or it is not reached."""
    cap = getattr(state, "budget_usd", None)
    if not isinstance(cap, (int, float)) or cap <= 0:
        return ""
    since = getattr(state, "budget_usd_since", None)
    spent = usd_spent_since(store.cfg.runlog_file, since)
    if spent < cap:
        return ""
    when = f" since {since[:16].replace('T', ' ')} UTC" if since else ""
    return (f"spending cap reached (${spent:.2f} / ${cap:.2f}{when}) — raise it in the Desk's Controls drawer "
            "or with `/budget <usd>` there, or clear it with `/budget 0`")
