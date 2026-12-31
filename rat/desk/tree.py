"""The Web Desk's tree routes (server/ratCoreTreeRoutes.ts), one function per route.

Each takes the request's JSON payload and prints its JSON answer, as the script it replaced printed it on
stdout; `python -m rat.desk <module>.<function>` runs one (rat/desk/__main__.py).
"""
from __future__ import annotations

__all__ = [
    "resume_run",
    "post_rat_core_trees_by_id_resume_prepare",
    "post_rat_core_trees_by_id_cancel",
    "post_rat_core_trees_by_id_decide",
    "patch_rat_core_trees_by_id_nodes_by_nodeid",
]


_NO_TREE_FOLDER = "Tree {id} has no folder to work in (saved: {folder}), so it is not resumed."


def _tree_folder(t):
    """The folder a saved /tree works in, or None when it names none or the folder is gone."""
    from pathlib import Path
    folder = str(getattr(t, "workdir", "") or "")
    return Path(folder) if folder and Path(folder).is_dir() else None


def post_rat_core_trees_by_id_resume_prepare(payload: dict) -> None:
    """POST /api/rat-core/trees/:id/resume."""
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
    if not _tree_folder(t):  # never "." instead: the server's own folder, the RAT checkout
        print(json.dumps({"ok": False, "noFolder": True, "error": _NO_TREE_FOLDER.format(id=t.id, folder=t.workdir or "none")}))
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
    now = time.time()
    t.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1
    t.updated = now
    t.status = "running"
    new_event = {"seq": t.seq, "ts": now, "kind": "tree_resume", "detail": payload.get("builder") or ""}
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


def post_rat_core_trees_by_id_cancel(payload: dict) -> None:
    """POST /api/rat-core/trees/:id/cancel."""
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
    target_status = "cancelled" if payload.get("targetStatus") == "cancelled" else "paused"
    detail = "Paused from RAT Desk" if target_status == "paused" else "Cancelled from RAT Desk"
    # A run in another process (rat tree in a terminal) holds the run lock and saves its own copy of the tree on
    # every event: a status written here was undone by its next save. Ask it to stop instead (it polls a stop
    # file), and edit the tree only once the lock is ours.
    from rat.tree import StillRunning, clear_stop_request, request_stop, running_lock
    deadline = time.time() + float(payload.get("waitSeconds") or 4)
    asked = False
    while True:
        _held = running_lock(cfg.state_dir, t.id)
        try:
            _held.__enter__()  # released when this process exits
            break
        except StillRunning:
            if not asked:
                request_stop(cfg.state_dir, t.id, target_status, detail)
                asked = True
            if time.time() >= deadline:  # still running: it stops at its next step; the run saves the status
                t = load_tree(cfg.state_dir, t.id)
                print(json.dumps({"ok": True, "pending": True, "tree": t.to_dict(), "events": read_events(cfg.state_dir, t.id)[-500:]}, ensure_ascii=False))
                return
            time.sleep(0.2)
    clear_stop_request(cfg.state_dir, t.id)  # the run has ended (or never took it): nothing is left to stop
    t = load_tree(cfg.state_dir, t.id)  # read again under the lock: the run may have saved its end
    events = read_events(cfg.state_dir, t.id)
    if t.status == target_status or (t.phase == "end" and t.status in ("done", "unverified")):
        # the run stopped itself on the request, or finished first: a finished tree is not relabelled
        print(json.dumps({"ok": True, "tree": t.to_dict(), "events": events[-500:]}, ensure_ascii=False))
        return
    now = time.time()
    t.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1
    t.updated = now
    t.status = target_status
    for n in [t.root, *t.nodes]:
        if n.status == "running":
            n.status = "waiting"
    new_event = {"seq": t.seq, "ts": now, "kind": "tree_end", "tree_status": target_status, "detail": detail}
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


def post_rat_core_trees_by_id_decide(payload: dict) -> None:
    """POST /api/rat-core/trees/:id/decide."""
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
    if not _tree_folder(t):  # never "." instead: the server's own folder, the RAT checkout
        print(json.dumps({"ok": False, "noFolder": True, "error": _NO_TREE_FOLDER.format(id=t.id, folder=t.workdir or "none")}))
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
    decision = payload["decision"]
    kind = payload["kind"]
    note = payload.get("note") or ""
    now = time.time()
    seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0))
    new_events = []
    if decision == "approve":
        if kind == "budget":
            t.budget.max_usd = round(max(1.0, float(t.budget.max_usd or 1.0)) * 2.0, 2)
            t.budget.max_tokens = int(max(10000, int(t.budget.max_tokens or 10000)) * 2)
            seq += 1
            new_events.append({"seq": seq, "ts": now, "kind": "budget_raised", "node": target_node, "detail": f"Raised cap to ${t.budget.max_usd:.2f}"})
        detail = note or ("Approved budget increase" if kind == "budget" else ("Approved quota override" if kind == "quota" else "Approved"))
        seq += 1
        new_events.append({"seq": seq, "ts": now, "kind": "answered", "node": target_node, "detail": detail})
        for n in [t.root, *t.nodes]:
            if n.id == target_node and n.status == "needs_you":
                n.status = "waiting"
        if t.status == "needs_you" and not any(n.status == "needs_you" for n in [t.root, *t.nodes]):
            t.status = "running" if payload.get("shouldResume") else "paused"
    else:
        detail = note or "Declined and paused"
        seq += 1
        new_events.append({"seq": seq, "ts": now, "kind": "answered", "node": target_node, "detail": detail})
        t.status = "paused"
    t.seq = seq
    t.updated = now
    ef = events_file(cfg.state_dir, t.id)
    ef.parent.mkdir(parents=True, exist_ok=True)
    with ef.open("a", encoding="utf-8") as fh:
        for ev in new_events:
            fh.write(json.dumps(ev, ensure_ascii=False) + "\n")
    tf = tree_file(cfg.state_dir, t.id)
    # A temp name of its own (pid + thread): two requests at once both wrote "<id>.json.tmp", and the later
    # os.replace found it gone (FileNotFoundError, a 503 for a change that was half written).
    atomic_write_json(tf, t.to_dict())
    updated_events = read_events(cfg.state_dir, t.id)[-500:]
    print(json.dumps({"ok": True, "tree": t.to_dict(), "events": updated_events}, ensure_ascii=False))


def patch_rat_core_trees_by_id_nodes_by_nodeid(payload: dict) -> None:
    """PATCH /api/rat-core/trees/:id/nodes/:nodeId."""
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
    # runnerManager.isRunning sees only runs this server started; a `rat tree` in a terminal holds the run lock and
    # saves its own copy of the tree on every event, undoing an edit made here.
    from rat.tree import StillRunning, running_lock
    _held = running_lock(cfg.state_dir, t.id)
    try:
        _held.__enter__()  # released when this process exits
    except StillRunning:
        print(json.dumps({"ok": False, "busy": True, "error": f"Tree {t.id} is running in another process (rat tree in a terminal?). Pause it first."}))
        return
    t = load_tree(cfg.state_dir, t.id)  # read again under the lock
    target = None
    for n in [t.root, *t.nodes]:
        if n.id == payload["nodeId"]:
            target = n
            break
    if target is None:
        print(json.dumps({"ok": False, "missingNode": True, "error": "Step not found."}))
        return
    p = payload["patch"]
    changes = []
    if "goal" in p:
        target.goal = p["goal"]
        changes.append("goal updated")
    if "check" in p:
        target.check = p["check"]
        changes.append("check updated")
    if "lane" in p:
        target.lane = p["lane"]
        changes.append(f"lane={p['lane'] or 'auto'}")
    if p.get("retry"):
        target.status = "waiting"
        target.error_lines = []
        target.result = ""
        changes.append("queued for retry")
    elif "status" in p:
        target.status = p["status"]
        changes.append(f"status={p['status']}")
    if target.status == "waiting" and t.status in ("failed", "stopped", "cancelled"):
        t.status = "running" if payload.get("shouldResume") else "paused"
    elif target.status == "waiting" and payload.get("shouldResume"):
        t.status = "running"
    events = read_events(cfg.state_dir, t.id)
    now = time.time()
    t.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1
    t.updated = now
    new_event = {"seq": t.seq, "ts": now, "kind": "node_updated", "node": target.id, "detail": ", ".join(changes)}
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


def resume_run(payload: dict) -> None:
    """The background /tree run that POST /api/rat-core/trees/:id/resume starts (server/treeRunnerManager.ts)."""
    from rat.config import load_config
    from rat.engine import WakeupEngine
    from rat.tree import load_tree, run_tree
    cfg = load_config()
    t = load_tree(cfg.state_dir, payload["id"])
    eng = WakeupEngine(cfg)
    builder = payload.get("builder") or None
    workdir = _tree_folder(t)
    if workdir is None:  # the prepare step refuses first; this guards a run started some other way
        raise ValueError(_NO_TREE_FOLDER.format(id=t.id, folder=t.workdir or "none"))
    run_tree(eng, t, workdir=workdir, builder=builder)
