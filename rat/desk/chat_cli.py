"""The Web Desk's chat cli routes (server/ratDiagnosticsChatCliRoutes.ts), one function per route.

Each takes the request's JSON payload and prints its JSON answer, as the script it replaced printed it on
stdout; `python -m rat.desk <module>.<function>` runs one (rat/desk/__main__.py).
"""
from __future__ import annotations

__all__ = [
    "post_rat_chat_undo",
    "get_rat_chat_meta",
    "post_rat_chat_meta",
    "get_rat_chat",
    "post_rat_core_trees_by_id_answer",
    "get_rat_cli_state",
    "post_rat_cli_action",
]


def post_rat_chat_undo(payload: dict) -> None:
    """POST /api/rat/chat/undo."""
    import json
    from rat.config import load_config
    from rat.store import WorkspaceStore
    from rat.undo_turn import undo_last
    inp = payload
    print(json.dumps(undo_last(WorkspaceStore(load_config()), inp["project"], inp["chatId"]), ensure_ascii=False))


def get_rat_chat_meta(payload: dict) -> None:
    """GET /api/rat/chat/meta."""
    import json
    from rat.config import load_config
    from rat.log import warn
    p = load_config().state_dir / "desk_meta.json"
    if not p.is_file():
        print(json.dumps({"titles": {}, "pinnedChats": [], "pinnedPlates": [], "hiddenPlates": []}))
    else:
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
        except Exception as exc:
            warn("desk chat meta: unreadable desk meta: %s", exc)
            d = {}
        print(json.dumps({
            "titles": d.get("titles") if isinstance(d.get("titles"), dict) else {},
            "pinnedChats": d.get("pinnedChats") if isinstance(d.get("pinnedChats"), list) else [],
            "pinnedPlates": d.get("pinnedPlates") if isinstance(d.get("pinnedPlates"), list) else [],
            "hiddenPlates": d.get("hiddenPlates") if isinstance(d.get("hiddenPlates"), list) else [],
        }))


def post_rat_chat_meta(payload: dict) -> None:
    """POST /api/rat/chat/meta."""
    import json
    from rat.config import load_config
    from rat.store import atomic_write_json
    from rat.log import warn
    p = load_config().state_dir / "desk_meta.json"
    cur = {}
    if p.is_file():
        try:
            cur = json.loads(p.read_text(encoding="utf-8")) or {}
        except Exception as exc:
            warn("desk chat meta: unreadable desk meta: %s", exc)
            cur = {}
    for k in ("titles", "pinnedChats", "pinnedPlates", "hiddenPlates"):
        if k in payload and payload[k] is not None:
            cur[k] = payload[k]
    atomic_write_json(p, cur)
    print(json.dumps({"ok": True, **cur}))


def get_rat_chat(payload: dict) -> None:
    """GET /api/rat/chat."""
    import json, re
    from pathlib import Path
    from rat.ask import hide_ask
    from rat.board import extra_session_dirs_for_repo, find_project, repo_member_dirs
    from rat.config import load_config
    from rat.desk_chat import PAGE, chat_page, made_files, only_asks_for_more, own_note
    from rat.health import evaluate_chat_health
    from rat.session import SessionManager
    from rat.store import WorkspaceStore
    inp = payload
    wanted = str(inp.get("project") or "")
    cid = str(inp.get("chatId") or "")
    # An older page: the PAGE turns before this place in the chat (the Desk's "older turns"); None = the last ones.
    try:
        before = int(inp["before"]) if inp.get("before") not in (None, "") else None
    except (TypeError, ValueError):
        before = None
    if cid.startswith(("claude:", "antigravity:")):  # held in another app: its own transcript is the chat
        from rat.chat_index import messages_page
        got = messages_page(cid, before, PAGE)
        print(json.dumps({"available": True, "messages": got["messages"], **({} if before is not None else {"latestDiff": ""}),
                          "turnCount": got["turnCount"], "firstTurn": got["firstTurn"]}, ensure_ascii=False))
        return
    if not wanted.strip():
        from rat.board import NO_PROJECT
        print(json.dumps({"available": False, "reason": NO_PROJECT, "messages": []}))
        return
    cfg = load_config()
    store = WorkspaceStore(cfg)
    state = store.load_state()
    found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=store)
    if found is None:
        print(json.dumps({"available": False, "reason": "Project not found.", "messages": []}))
        return
    main_root, members = repo_member_dirs(found, state)
    page, home = None, main_root

    def _read(fp):
        got = chat_page(fp, before, PAGE) if fp.is_file() else None
        return got if got is not None and got.total and (got.turns or before is not None) else None

    if cid.startswith("default@"):  # one of several folders that each had a chat called "default"
        cid, _, slug = cid.partition("@")
        page = _read(store.cfg.sessions_dir / Path(slug).name / f"{cid}.jsonl")
        members = []
    # Every folder of a repo can hold a chat called "default": the graph shows the one used last, so read that one
    held = [(store._chat_file(m, cid), m) for m in members if m.is_dir()]
    for _, mdir in sorted(((f.stat().st_mtime_ns, m) for f, m in held if f.is_file()), reverse=True):
        page = _read(store._chat_file(mdir, cid))
        if page is not None:
            home = mdir
            break
    if page is None:
        for sdir in extra_session_dirs_for_repo(store, main_root, members):
            page = _read(sdir / f"{cid}.jsonl")
            if page is not None:
                break
    placed = page.turns if page is not None else []
    turns = [t for _, t in placed]
    total = page.total if page is not None else 0
    raw_base = cfg.raw_dir.resolve()
    def _resolve_turn_diff(t):
        d = t.diff or ""
        if "[diff cut: whole diff in " in d:
            idx = d.rfind("[diff cut: whole diff in ")
            pstr = d[idx + len("[diff cut: whole diff in "):].rstrip("]\r\n ")
            pp = Path(pstr).resolve() if pstr else None
            if pp and str(pp).startswith(str(raw_base) + "/") and pp.is_file():
                try:
                    return pp.read_text(encoding="utf-8", errors="ignore")
                except OSError:
                    pass
        return d
    msgs = []
    resolved_diffs = []
    # Ids are each turn's place in the whole chat: they stay the same as the chat grows and across pages.
    for idx, t in placed:
        note = own_note(t.prompt)
        if note:  # RAT wrote this one, not the user
            msgs.append({"id": f"{cid}-u-{idx}", "role": "user", "by": "rat", "content": note[0], "detail": note[1], "timestamp": t.timestamp})
        elif t.prompt:
            msgs.append({"id": f"{cid}-u-{idx}", "role": "user", "content": t.prompt[:12000], "timestamp": t.timestamp})
        resp_body, _ = hide_ask(t.response or "")
        if only_asks_for_more(t):  # the next run is the stronger model; without one the reason is the answer
            resp_body = "" if idx + 1 < total else "This needs a stronger model: " + resp_body.strip().removeprefix("ESCALATE:").strip()
        if t.refused:
            back = re.search(r"resets [^·]+", resp_body)
            resp_body = "Not delivered: the agent was out of turns" + (f", {back.group(0).strip()}" if back else "") + "."
        tdiff = _resolve_turn_diff(t)
        if tdiff.strip():
            resolved_diffs.append(tdiff)
        if resp_body or tdiff:
            msgs.append({
                "id": f"{cid}-a-{idx}",
                "role": "assistant",
                "content": resp_body[:16000],
                "agent": t.agent or "claude",
                "model": t.model or "",
                "diff": tdiff[:40000],
                "tokens": t.tokens,
                "checkPassed": t.check_passed,
                "verdict": t.verdict,
                "timestamp": t.timestamp,
            })
    paging = {"turnCount": total, "firstTurn": page.first if page is not None else 0,
              "tokens": page.tokens if page is not None else None}
    if before is not None:  # an older page: only its messages; the rest is the last page's
        print(json.dumps({"available": True, "messages": msgs, **paging}, ensure_ascii=False))
        return
    latest_diff = resolved_diffs[-1] if resolved_diffs else ""
    own = SessionManager(store, state).get_config(home, cid)
    setup = {"agent": own.agent, "model": own.model, "mode": own.mode, "effort": own.effort}
    health = evaluate_chat_health(turns, cfg.chat_cap_for(turns[-1].agent)) if turns else None
    chat_health = {"level": health.level, "verdict": health.verdict(), "memoryPct": round(health.remaining_pct) if health.tokens_exact else None, "onTrackPct": health.on_track_pct} if health else None
    print(json.dumps({"available": True, "messages": msgs, "latestDiff": (latest_diff or "")[:40000], "health": chat_health, "setup": setup, "made": made_files(turns, home), **paging}, ensure_ascii=False))


def post_rat_core_trees_by_id_answer(payload: dict) -> None:
    """POST /api/rat-core/trees/:id/answer."""
    import json, time
    from rat.config import load_config
    from rat.tree import events_file, load_tree, read_events, tree_file
    from rat.jsonio import atomic_write_json
    cfg = load_config()
    try:
        t = load_tree(cfg.state_dir, payload["id"])
    except FileNotFoundError as exc:
        print(json.dumps({"ok": False, "missing": True, "error": str(exc)}))
        return
    # A run in another process (rat tree in a terminal) holds this lock and saves its own copy of the tree on every
    # event: an edit made here was undone by its next save, and both handed out the same event seq.
    from rat.tree import StillRunning, running_lock
    _held = running_lock(cfg.state_dir, t.id)
    try:
        _held.__enter__()  # released when this process exits
    except StillRunning:
        print(json.dumps({"ok": False, "busy": True, "error": f"Tree {t.id} is running in another process (rat tree in a terminal?). Answer it there, or stop that run first."}))
        return
    t = load_tree(cfg.state_dir, t.id)  # read again under the lock
    events = read_events(cfg.state_dir, t.id)
    target_node = str(payload.get("nodeId") or "").strip()
    if not target_node:
        open_by_node = {}
        for ev in events:
            k = str(ev.get("node") or "root")
            if ev.get("kind") == "needs_you":
                open_by_node[k] = ev
            elif ev.get("kind") == "answered":
                open_by_node.pop(k, None)
        if open_by_node:
            target_node = sorted(open_by_node.items(), key=lambda item: int(item[1].get("seq", 0)))[-1][0]
        else:
            target_node = "root"
    now = time.time()
    t.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1
    t.updated = now
    new_event = {"seq": t.seq, "ts": now, "kind": "answered", "node": target_node, "detail": payload["answer"]}
    for n in [t.root, *t.nodes]:
        if n.id == target_node and n.status == "needs_you":
            n.status = "waiting"
    if t.status == "needs_you" and not any(n.status == "needs_you" for n in [t.root, *t.nodes]):
        t.status = "paused"
    ef = events_file(cfg.state_dir, t.id)
    ef.parent.mkdir(parents=True, exist_ok=True)
    with ef.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(new_event, ensure_ascii=False) + "\n")
    tf = tree_file(cfg.state_dir, t.id)
    # A temp name of its own (pid + thread): two requests at once both wrote "<id>.json.tmp", and the later
    # os.replace found it gone (FileNotFoundError, a 503 for a change that was half written).
    atomic_write_json(tf, t.to_dict())
    updated_events = read_events(cfg.state_dir, t.id)[-500:]
    print(json.dumps({"ok": True, "tree": t.to_dict(), "events": updated_events}, ensure_ascii=False))


def get_rat_cli_state(payload: dict) -> None:
    """GET /api/rat/cli-state."""
    import json
    from rat.board import desk_chat
    from rat.config import load_config
    from rat.store import WorkspaceStore
    from rat.log import warn
    p = payload
    cfg = load_config()
    store = WorkspaceStore(cfg)
    state = store.load_state()
    # The open chat's project, not Path("."): the server's own folder is the RAT checkout.
    workdir, _cid = desk_chat(store, state, str(p.get("project") or ""), str(p.get("chatId") or ""))
    skills = []
    try:
        # rat.skills has no discover_skills: the list was always empty. A project's learned skills are in its file.
        from rat.skills import load_skills, skills_path_for
        for s in (load_skills(skills_path_for(workdir, cfg)) if workdir is not None else []):
            skills.append({"name": s.title, "description": ", ".join(s.keywords)[:140]})
    except Exception as exc:
        warn("desk cli-state: skills not read: %s", exc)
        skills = []
    jobs = []
    try:
        # rat.jobs has no list_jobs: the list was always empty. Its records are state/jobs/<id>.json (.delivered once
        # the result went back to its chat).
        from rat.jobs import listing
        for j in listing(cfg.state_dir / "jobs")[:15]:
            jobs.append({"id": str(j.get("id", "")), "status": j["state"], "title": str(j.get("command") or "")[:120], "agent": ""})
    except Exception as exc:
        warn("desk cli-state: jobs not read: %s", exc, once="desk-cli-state-jobs")
        jobs = []
    records = []
    try:
        # The store has no read_history: the summary read it, failed quietly and was always 0.
        from rat.runlog import read_entries
        records = read_entries(cfg.runlog_file, last=100)
    except Exception as exc:
        warn("desk cli-state: run log not read: %s", exc)
        records = []
    total_tokens = sum(int(r.tokens or 0) for r in records)
    est_usd = sum(float(r.cost_usd or 0.0) for r in records)
    # RAT_ORDER is cfg.default_order (there is no cfg.order: the drawer showed a fixed list).
    ladder = list(cfg.default_order)
    # The check command is kept per project (/check), not in the config or the state.
    check_cmd = (store.get_check_cmd(workdir) if workdir is not None else None) or ""
    budget_usd = state.budget_usd
    spent_usd = None
    if budget_usd:
        from rat.budget_guard import usd_spent_since
        spent_usd = round(usd_spent_since(cfg.runlog_file, state.budget_usd_since), 4)
    print(json.dumps({
        "available": True,
        "source": "live",
        "leanMode": bool(getattr(state, "lean_mode", True)),
        "dietPaused": bool(getattr(state, "diet_paused", False)),
        "assistMode": bool(getattr(state, "assist_mode", True)),
        "budgetUsd": float(budget_usd) if isinstance(budget_usd, (int, float)) else None,
        "budgetSpentUsd": spent_usd,
        "checkCommand": str(check_cmd),
        "ladder": [str(x) for x in ladder[:12]],
        "skills": skills[:30],
        "jobs": jobs[:20],
        "costSummary": {"totalCalls": len(records), "totalTokens": int(total_tokens), "estimatedUsd": round(est_usd, 4)},
    }, ensure_ascii=False))


def post_rat_cli_action(payload: dict) -> None:
    """POST /api/rat/cli-action."""
    import json
    from pathlib import Path
    from rat.board import desk_chat
    from rat.config import load_config
    from rat.engine import WakeupEngine
    from rat.log import warn
    p = payload
    action = str(p.get("action") or "")
    val = p.get("value")
    cfg = load_config()
    eng = WakeupEngine(cfg)
    state = eng.store.load_state()
    # The chat the user has open (project + chatId), not Path("."), the server's own folder.
    workdir, open_cid = desk_chat(eng.store, state, str(p.get("project") or ""), str(p.get("chatId") or ""))
    if action == "lean":
        nxt = (not bool(getattr(state, "lean_mode", True))) if val is None else bool(val)
        state.lean_mode = nxt
        eng.store.save_state(state)
        print(json.dumps({"ok": True, "action": action, "leanMode": nxt, "summary": f"Lean mode {'ON' if nxt else 'OFF'}", "output": f"lean_mode = {nxt}"}))
    elif action == "diet":
        cur_paused = bool(getattr(state, "diet_paused", False))
        nxt_enabled = cur_paused if val is None else bool(val)
        state.diet_paused = not nxt_enabled
        eng.store.save_state(state)
        print(json.dumps({"ok": True, "action": action, "dietPaused": not nxt_enabled, "summary": f"Token Diet {'ON' if nxt_enabled else 'PAUSED'}", "output": f"diet_paused = {not nxt_enabled}"}))
    elif action == "assist":
        nxt = (not bool(getattr(state, "assist_mode", True))) if val is None else bool(val)
        state.assist_mode = nxt
        eng.store.save_state(state)
        print(json.dumps({"ok": True, "action": action, "assistMode": nxt, "summary": f"RAT Assist {'ON' if nxt else 'OFF'}", "output": f"assist_mode = {nxt}"}))
    elif action == "budget":
        from rat.budget_guard import usd_spent_since
        if val is None or val == "":
            cur = state.budget_usd
            spent = usd_spent_since(eng.cfg.runlog_file, state.budget_usd_since) if cur else None
            told = f"${spent:.2f} of ${cur:.2f} spent since {(state.budget_usd_since or '')[:16].replace('T', ' ')} UTC" if cur else "unlimited"
            print(json.dumps({"ok": True, "action": action, "budgetUsd": cur, "spentUsd": spent, "summary": f"Budget cap: {told}", "output": f"budget_usd = {cur}"}))
        else:
            cap = float(val)
            if cap > 0 and not state.budget_usd:
                from datetime import datetime, timezone
                # Only runs from now on count: a new cap is not spent already by older runs. Changing a cap keeps its start.
                state.budget_usd_since = datetime.now(timezone.utc).isoformat()
            state.budget_usd = cap if cap > 0 else None
            if not state.budget_usd:
                state.budget_usd_since = None
            eng.store.save_state(state)
            print(json.dumps({"ok": True, "action": action, "budgetUsd": state.budget_usd, "summary": f"Budget cap set to {state.budget_usd if state.budget_usd else 'unlimited'}", "output": f"budget_usd = {state.budget_usd}"}))
    elif action == "rename":
        from rat.board import find_project
        title = str(p.get("title") or "").strip()[:140]
        wanted, cid = str(p.get("project") or ""), str(p.get("chatId") or "")
        found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=eng.store) if wanted and cid else None
        if found is None or not found.is_dir() or not title or ":" in cid:
            print(json.dumps({"ok": False, "action": action, "error": "No RAT chat to rename: give the project and chatId of one."}))
        else:
            eng.store.rename_chat(found, cid, title)
            print(json.dumps({"ok": True, "action": action, "summary": f"Renamed chat to {title}", "output": title}))
    elif action in ("router", "ladder", "quota", "doctor", "cost", "skills", "jobs", "check"):
        runtimes = eng.probe_runtimes() if action in ("router", "ladder", "quota") else ()
        lines = []
        if action in ("router", "ladder"):
            try:
                dec = eng.choose_agent(runtimes=runtimes)
                lines.append(f"Selected lane: {dec.agent} ({dec.reason})")
            except Exception as exc:
                lines.append(f"Route error: {exc}")
            lines.append("Ladder: " + " -> ".join(str(x) for x in cfg.default_order))
            for r in runtimes:
                lines.append(f"  {r.name}: {'ready' if r.available and r.healthy else 'unavailable'} ({r.note or 'ok'})")
        elif action == "quota":
            for r in runtimes:
                h5 = f"{r.h5_rem}%" if r.h5_rem is not None else "n/a"
                d7 = f"{r.d7_rem}%" if r.d7_rem is not None else "n/a"
                lines.append(f"{r.name}: 5h={h5} · 7d={d7} · source={r.quota_source or 'probe'}")
        elif action == "doctor":
            if workdir is None:
                lines.append("No chat open: select a chat to see its health.")
            else:
                try:
                    h = eng.assess_chat_health(eng.store.load_turns(workdir, chat_id=open_cid))
                    lines.append(f"Health: {h.level} ({h.score}/100) · syndrome={h.syndrome}")
                    lines.append(f"Chat: {workdir.name} · {open_cid}")
                    lines.append(f"Burn/turn: {h.burn_per_turn} tok · Est turns left: {h.est_turns_left}")
                    lines.append(f"Prescription: {h.prescription}")
                except Exception as exc:
                    lines.append(f"Chat health unavailable: {exc}")
        elif action == "cost":
            # The store has no read_history: /cost failed and the Desk called the backend offline.
            from rat.runlog import read_entries
            recs = read_entries(cfg.runlog_file, last=50)
            tok = sum(int(r.tokens or 0) for r in recs)
            usd = sum(float(r.cost_usd or 0.0) for r in recs)
            lines.append(f"Recent calls: {len(recs)} · Tokens: {tok:,} · Est cost: ${usd:.4f}")
        elif action == "skills":
            from rat.skills import load_skills, skills_path_for
            if workdir is None:
                lines = ["No chat open: select a chat to see its project's skills."]
            else:
                sk = load_skills(skills_path_for(workdir, cfg))
                lines = [f"{s.title}: {', '.join(s.keywords)[:90]}" for s in sk] or [f"No learned skills in {workdir.name} yet."]
        elif action == "jobs":
            try:
                from rat.jobs import listing
                js = listing(cfg.state_dir / "jobs")[:15]
                lines = [f"[{j['state']}] {j.get('id', '')} — {str(j.get('command') or '')[:80]}" for j in js] or ["No background jobs running or finished in the last day."]
            except Exception as exc:
                warn("desk /jobs: jobs not read: %s", exc, once="desk-cli-jobs")
                lines = ["Background jobs could not be read (see rat.log)."]
        elif action == "check":
            cmd = (eng.store.get_check_cmd(workdir) if workdir is not None else None) or "(none configured)"
            lines.append(f"Configured check command: {cmd}")
        print(json.dumps({"ok": True, "action": action, "summary": lines[0] if lines else f"/{action} complete", "output": "\n".join(lines)}, ensure_ascii=False))
    else:
        print(json.dumps({"ok": False, "error": "Unsupported action"}))
