"""The Web Desk's execution routes (server/ratCoreExecutionRoutes.ts), one function per route.

Each takes the request's JSON payload and prints its JSON answer, as the script it replaced printed it on
stdout; `python -m rat.desk <module>.<function>` runs one (rat/desk/__main__.py).
"""
from __future__ import annotations

__all__ = [
    "post_rat_core_handoff",
    "post_rat_core_trim",
    "post_rat_core_undo",
]


def post_rat_core_handoff(payload: dict) -> None:
    """POST /api/rat-core/handoff."""
    import json
    from rat.config import load_config
    from rat.desk_turn import place
    from rat.engine import WakeupEngine
    eng = WakeupEngine(load_config())
    state = eng.store.load_state()
    cid = str(payload["chatId"])
    try:
        workdir = place(eng.store, state, str(payload["project"]), cid)
    except ValueError as exc:
        print(json.dumps({"ok": False, "available": True, "reason": str(exc)}))
        return
    out = eng.run_handoff(workdir, cid, state, use_ollama=True)
    saved = max(0, int(out.tokens_before) - int(out.tokens_after))
    if saved > 0:
        eng.store.record_diet_savings(state, "handoff_saved_tokens", saved)
    print(json.dumps({
        "ok": True,
        "available": True,
        "new_chat_id": out.new_chat_id,
        "summary": out.summary,
        "tokens_before": out.tokens_before,
        "tokens_after": out.tokens_after,
        "used_ollama": out.used_ollama,
    }, ensure_ascii=False))


def post_rat_core_trim(payload: dict) -> None:
    """POST /api/rat-core/trim."""
    import json
    from rat.config import load_config
    from rat.desk_turn import place
    from rat.engine import WakeupEngine
    eng = WakeupEngine(load_config())
    state = eng.store.load_state()
    cid = str(payload["chatId"])
    try:
        workdir = place(eng.store, state, str(payload["project"]), cid)
    except ValueError as exc:
        print(json.dumps({"ok": False, "available": True, "reason": str(exc)}))
        return
    before_t, after_t = eng.trim_chat(workdir, cid, state)
    print(json.dumps({
        "ok": True,
        "available": True,
        "chat_id": cid,
        "tokens_before": int(before_t),
        "tokens_after": int(after_t),
        "saved": max(0, int(before_t) - int(after_t)),
        "trimmed": int(after_t) < int(before_t),  # False: nothing was done (a small chat), the session was kept
    }, ensure_ascii=False))


def post_rat_core_undo(payload: dict) -> None:
    """POST /api/rat-core/undo."""
    import json
    from rat import worktree
    from rat.board import desk_folder
    from rat.config import load_config
    from rat.store import WorkspaceStore
    patch = str(payload.get("patch") or "")
    apply_flag = bool(payload.get("apply", False))
    full = worktree.find_recorded_diff(load_config().raw_dir, patch, str(payload.get("taskId") or "") or None)
    if full is None:
        print(json.dumps({"ok": False, "applied": False, "message": "This diff does not match any recorded RAT run, so it was not applied."}))
        return
    store = WorkspaceStore(load_config())
    try:  # the project the request names; "." was the server's own folder, the RAT checkout
        workdir = desk_folder(store, store.load_state(), str(payload.get("project") or "")).resolve()
    except ValueError as exc:
        print(json.dumps({"ok": False, "applied": False, "message": str(exc)}))
        return
    ok, msg = worktree.undo_patch(workdir, full, apply=apply_flag)
    print(json.dumps({
        "ok": bool(ok),
        "applied": bool(ok and apply_flag),
        "message": msg or ("Reverted cleanly." if (ok and apply_flag) else ("Clean reverse-apply verified." if ok else "Patch no longer applies cleanly.")),
    }, ensure_ascii=False))
