"""The Web Desk's status routes (server/ratDiagnosticsStatusRoutes.ts), one function per route.

Each takes the request's JSON payload and prints its JSON answer, as the script it replaced printed it on
stdout; `python -m rat.desk <module>.<function>` runs one (rat/desk/__main__.py).
"""
from __future__ import annotations

__all__ = [
    "get_rat_core_status",
    "get_rat_core_models",
    "get_rat_core_history",
    "get_rat_core_raw",
    "get_rat_core_trees",
    "get_rat_core_trees_by_id",
    "get_rat_vitals",
    "post_rat_vitals_sync",
]


def get_rat_core_status(payload: dict) -> None:
    """GET /api/rat-core/status."""
    import json
    from rat.board import desk_chat
    from rat.config import load_config
    from rat.engine import WakeupEngine
    from rat.log import warn
    cfg = load_config()
    eng = WakeupEngine(cfg)
    runtimes = eng.probe_runtimes()
    route = None
    # Why there is no route (no agent CLI on PATH, a bad RAT_ORDER): it used to be swallowed.
    route_error = None
    try:
        dec = eng.choose_agent(runtimes=runtimes)
        route = {"agent": dec.agent, "reason": dec.reason, "triaged_local": dec.triaged_local}
    except Exception as exc:
        route = None
        route_error = str(exc) or type(exc).__name__
    credits = eng.store.read_credits()
    state = eng.store.load_state()
    p = payload
    # Not Path("."): that is the server's own folder, and its chat is not the one the user has open.
    workdir, cid = desk_chat(eng.store, state, str(p.get("project") or ""), str(p.get("chatId") or ""))
    chat_health = None
    try:
        if workdir is None:
            raise LookupError("no chat open")
        turns = eng.store.load_turns(workdir, chat_id=cid)
        h = eng.assess_chat_health(turns, lane=(route["agent"] if route else None))
        chat_health = {
            "level": h.level,
            "score": int(h.score),
            "syndrome": h.syndrome,
            "reason": h.reason,
            "prescription": h.prescription,
            "recommended_cmd": h.recommended_cmd,
            "burn_per_turn": int(h.burn_per_turn),
            "est_turns_left": h.est_turns_left,
            "signal_pct": int(h.signal_pct),
            "cache_hit_pct": h.cache_hit_pct,
            "turn_count": int(h.turns),
            "tokens_used": int(h.last_tokens),
            "token_cap": int(h.token_cap),
        }
    except Exception as exc:
        warn("desk status: no chat health: %s", exc)
        chat_health = None
    ds = state.diet_stats if isinstance(state.diet_stats, dict) else {}
    evs = state.diet_events if isinstance(state.diet_events, list) else []
    diet_buckets = {
        "lean_saved_tokens": int(ds.get("lean_saved_tokens") or 0),
        "cache_read_tokens": int(ds.get("cache_read_tokens") or 0),
        "dedup_saved_tokens": int(ds.get("dedup_saved_tokens") or 0),
        "slice_saved_tokens": int(ds.get("slice_saved_tokens") or 0),
        "radar_saved_tokens": int(ds.get("radar_saved_tokens") or 0),
        "log_compress_saved_tokens": int(ds.get("log_compress_saved_tokens") or 0),
        "local_intercept_saved_tokens": int(ds.get("local_intercept_saved_tokens") or 0),
        "handoff_saved_tokens": int(ds.get("handoff_saved_tokens") or 0),
    }
    diet_savings = {
        **diet_buckets,
        "baseline_input_tokens": int(ds.get("baseline_input_tokens") or 0),
        "total_saved_tokens": sum(diet_buckets.values()),
        "diet_paused": bool(getattr(state, "diet_paused", False)),
        "recent_events": evs[-20:],
    }
    def _eta(name):
        try:
            return eng.store.quota_eta(name)
        except Exception as exc:
            warn("desk status: no quota eta: %s", exc)
            return None
    print(json.dumps({
        "available": True,
        "auto_triage": bool(cfg.auto_triage),
        "local_model": cfg.local_model,
        "credits": credits,
        "lean_mode": bool(getattr(state, "lean_mode", True)),
        "assist_mode": bool(getattr(state, "assist_mode", True)),
        "route": route,
        "route_error": route_error,
        "chat_health": chat_health,
        "diet_savings": diet_savings,
        "runtimes": [{
            "name": r.name,
            "available": r.available,
            "healthy": r.healthy,
            "note": r.note,
            "d7_rem": r.d7_rem,
            "h5_rem": r.h5_rem,
            "quota_source": r.quota_source,
            "quota_age_seconds": r.quota_age_seconds,
            "eta_seconds": _eta(r.name),
        } for r in runtimes],
    }, ensure_ascii=False))


def get_rat_core_models(payload: dict) -> None:
    """GET /api/rat-core/models."""
    import json
    from rat.config import load_config
    from rat.models import models_for_agent
    agent = str(payload.get("agent") or "agy-claude")
    cfg = load_config()
    def items(a): return [{"slug": s, "label": l} for s, l in models_for_agent(a, cfg.state_dir)]
    if agent == "all":
        groups = [{"agent": a, "models": items(a)} for a in ("claude", "codex", "agy-gemini", "agy-claude", "agy-orch", "ollama", "agy-cheap", "gemini")]
        print(json.dumps({"ok": True, "available": True, "agent": agent, "groups": groups}, ensure_ascii=False))
    else:
        print(json.dumps({"ok": True, "available": True, "agent": agent, "models": items(agent)}, ensure_ascii=False))


def get_rat_core_history(payload: dict) -> None:
    """GET /api/rat-core/history."""
    import json
    from rat.config import load_config
    from rat.runlog import read_entries
    limit = max(1, min(80, int(payload.get("limit") or 25)))
    cfg = load_config()
    entries = read_entries(cfg.runlog_file, last=limit)
    recent = list(reversed(entries[-limit:]))
    print(json.dumps({"available": True, "entries": [{
        "task_id": e.task_id,
        "agent": e.agent,
        "version": e.version,
        "tokens": e.tokens,
        "seconds": round(float(e.seconds), 2),
        "verdict": e.verdict,
        "raw_log_paths": list(e.raw_log_paths),
        "timestamp": e.timestamp,
    } for e in recent]}, ensure_ascii=False))


def get_rat_core_raw(payload: dict) -> None:
    """GET /api/rat-core/raw."""
    import json
    from rat.config import load_config
    from rat.worktree import read_diff
    task_id = str(payload.get("taskId") or "").strip()
    cfg = load_config()
    base_dir = cfg.raw_dir.resolve()
    target = (base_dir / f"{task_id}.json").resolve()
    if not str(target).startswith(str(base_dir) + "/") and target != base_dir:
        print(json.dumps({"ok": False, "error": "Path outside raw_dir rejected"}))
        return
    if not target.is_file():
        print(json.dumps({"ok": False, "error": "Raw log not found"}))
        return
    # A log cut short came back as "json.decoder.JSONDecodeError: Expecting value ..." with 200.
    try:
        raw = json.loads(target.read_text(encoding="utf-8", errors="ignore"))
    except ValueError as exc:
        raw = exc
    if not isinstance(raw, dict):
        why = f"it is not valid JSON ({raw})" if isinstance(raw, ValueError) else "it is not a JSON object"
        print(json.dumps({"ok": False, "unreadable": True, "error": f"Raw log for task {task_id} cannot be read: {why}. File: {target}"}, ensure_ascii=False))
        return
    diff_txt = read_diff(raw, base_dir)
    print(json.dumps({
        "ok": True,
        "task_id": raw.get("task_id", task_id),
        "agent": raw.get("agent", ""),
        "version": raw.get("version", ""),
        "verdict": raw.get("verdict", "low"),
        "exit_code": raw.get("exit_code", 0),
        "task": str(raw.get("task") or "")[:1200],
        "stdout": str(raw.get("stdout") or "")[:16000],
        "stderr": str(raw.get("stderr") or "")[:4000],
        "diff": "(diff was cleaned)" if diff_txt is None else str(diff_txt)[:20000],
        "unsupported_claims": raw.get("unsupported_claims") or [],
    }, ensure_ascii=False))


def get_rat_core_trees(payload: dict) -> None:
    """GET /api/rat-core/trees."""
    import json
    from rat.config import load_config
    from rat.tree import list_trees
    cfg = load_config()
    print(json.dumps({"available": True, "trees": [{
        "id": t.id, "goal": t.goal.splitlines()[0][:200] if t.goal else "", "status": t.status,
        "phase": t.phase, "spent_usd": t.budget.spent_usd, "spent_tokens": t.budget.spent_tokens,
        "leaves": len(t.leaves()), "done": sum(1 for n in t.leaves() if n.status == "done"),
        "updated": t.updated, "created": t.created,
    } for t in list_trees(cfg.state_dir, limit=30)]}, ensure_ascii=False))


def get_rat_core_trees_by_id(payload: dict) -> None:
    """GET /api/rat-core/trees/:id."""
    import json
    from rat.config import load_config
    from rat.tree import load_tree, read_events
    cfg = load_config()
    try:
        t = load_tree(cfg.state_dir, payload["id"])
    except FileNotFoundError as exc:
        print(json.dumps({"ok": False, "missing": True, "error": str(exc)}))
        return
    after = int(payload.get("after") or 0)
    events = [e for e in read_events(cfg.state_dir, t.id) if int(e.get("seq", 0)) > after]
    print(json.dumps({"ok": True, "tree": t.to_dict(), "events": events[-500:]}, ensure_ascii=False))


def get_rat_vitals(payload: dict) -> None:
    """GET /api/rat/vitals."""
    import json
    from rat.config import load_config
    from rat.store import WorkspaceStore
    from rat.turns_left import turns_left
    cfg = load_config()
    print(json.dumps({"available": True, "usage": turns_left(WorkspaceStore(cfg), cfg)}))


def post_rat_vitals_sync(payload: dict) -> None:
    """POST /api/rat/vitals/sync."""
    import json
    from rat.config import load_config
    from rat.store import WorkspaceStore
    from rat.agy_usage import sync_claude_to_store, sync_to_store
    from rat.turns_left import turns_left
    from concurrent.futures import ThreadPoolExecutor
    cfg = load_config()
    store = WorkspaceStore(cfg)
    synced = {}
    errors = {}
    # The two probes (`agy -p /usage`, a one-word `claude -p`) wait on two separate programs: asked side by side, the
    # Sync button waits for the slower one, not for both one after the other (up to 20 + 30 s).
    with ThreadPoolExecutor(max_workers=2) as pool:
        agy = pool.submit(sync_to_store, store, timeout=20.0)
        claude = pool.submit(sync_claude_to_store, store, timeout=30.0)
    try:
        synced.update({k: list(v) for k, v in agy.result().items()})
    except Exception as exc:
        errors["agy"] = str(exc) or type(exc).__name__
    try:
        c_res = claude.result()
        if c_res is not None:
            synced["claude"] = list(c_res)
    except Exception as exc:
        errors["claude"] = str(exc) or type(exc).__name__
    print(json.dumps({"available": True, "synced": synced, "syncError": errors or None, "usage": turns_left(store, cfg)}))
