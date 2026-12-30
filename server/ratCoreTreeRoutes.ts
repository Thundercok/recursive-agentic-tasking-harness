import type { Express } from 'express';
import { ALLOWED_RAT_CORE_AGENTS } from './env.ts';
import { secretRefusal } from './secretGuard.ts';
import type { createRatCoreExecutors, PythonRunnerConfig } from './ratCoreExecutors.ts';
import { defaultTreeRunnerManager, type TreeRunnerManager } from './treeRunnerManager.ts';
import { CHAT_VIEW_KEYS, getRatReadCache, invalidateAround } from './ratReadCache.ts';

export const TREE_ID_RE = /^[a-f0-9]{4,32}$/;
export const NODE_ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;

const VALID_DECISIONS = new Set(['approve', 'decline']);
const VALID_GATE_KINDS = new Set(['budget', 'quota', 'question']);
const VALID_PATCH_STATUSES = new Set(['waiting', 'skipped']);

const MAX_GOAL_CHARS = 4000;
const MAX_CHECK_CHARS = 500;
const MAX_NOTE_CHARS = 4000;

function buildResumePythonScript(): string {
  return [
    'import json, sys',
    'from pathlib import Path',
    'from rat.config import load_config',
    'from rat.engine import WakeupEngine',
    'from rat.tree import load_tree, run_tree',
    'payload = json.loads(sys.stdin.read() or "{}")',
    'cfg = load_config()',
    't = load_tree(cfg.state_dir, payload["id"])',
    'eng = WakeupEngine(cfg)',
    'builder = payload.get("builder") or None',
    'workdir = Path(t.workdir) if getattr(t, "workdir", None) else Path(".").resolve()',
    'run_tree(eng, t, workdir=workdir, builder=builder)',
  ].join('\n');
}

export function registerRatCoreTreeRoutes(
  app: Express,
  pythonRunner: PythonRunnerConfig | null,
  executors: ReturnType<typeof createRatCoreExecutors>,
  runnerManager: TreeRunnerManager = defaultTreeRunnerManager
): void {
  const { runRatCorePython } = executors;
  const cache = getRatReadCache(executors);
  const pyBin = pythonRunner?.bin || process.env.RAT_PYTHON_BIN?.trim() || 'python3';

  function startTreeBackgroundResume(treeId: string, builder: string | null) {
    return runnerManager.startResume(treeId, {
      pyBin,
      script: buildResumePythonScript(),
      stdinPayload: { id: treeId, builder },
      // The run edits files and chats for minutes after the 202: drop what the Desk read before it ended.
      onExit: () => cache.invalidateAll(),
    });
  }

  // 1. Resume a saved /tree run in the background (non-blocking 202 Accepted)
  app.post('/api/rat-core/trees/:id/resume', async (req, res) => {
    const id = String(req.params.id || '');
    if (!TREE_ID_RE.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    invalidateAround(cache, res);

    const body = (req.body ?? {}) as { builder?: unknown };
    let builder: string | null = null;
    if (typeof body.builder === 'string' && body.builder.trim()) {
      const clean = body.builder.trim().toLowerCase();
      if (clean !== 'auto') {
        if (!ALLOWED_RAT_CORE_AGENTS.has(clean)) {
          res.status(400).json({ ok: false, error: `Unknown builder "${body.builder}".` });
          return;
        }
        builder = clean;
      }
    }

    if (runnerManager.isRunning(id)) {
      res.status(409).json({ ok: false, error: `Tree "${id}" is already running.` });
      return;
    }

    // Verify tree exists and mark it running atomically before spawning background execution
    const prepareScript = [
      'import json, os, sys, time',
      'from rat.config import load_config',
      'from rat.tree import events_file, load_tree, read_events, tree_file',
      'from rat.jsonio import atomic_write_json',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'try:',
      '    t = load_tree(cfg.state_dir, payload["id"])',
      'except FileNotFoundError as exc:',
      '    print(json.dumps({"ok": False, "missing": True, "error": str(exc)}))',
      '    raise SystemExit(0)',
      // A run in another process (rat tree in a terminal) holds this lock and saves its own copy of the tree on every
      // event: an edit made here was undone by its next save, and both handed out the same event seq.
      'from rat.tree import StillRunning, running_lock',
      '_held = running_lock(cfg.state_dir, t.id)',
      'try:',
      '    _held.__enter__()  # released when this process exits',
      'except StillRunning:',
      '    print(json.dumps({"ok": False, "busy": True, "error": f"Tree {t.id} is running in another process (rat tree in a terminal?). Answer it there, or stop that run first."}))',
      '    raise SystemExit(0)',
      't = load_tree(cfg.state_dir, t.id)  # read again under the lock',
      'events = read_events(cfg.state_dir, t.id)',
      'now = time.time()',
      't.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1',
      't.updated = now',
      't.status = "running"',
      'new_event = {"seq": t.seq, "ts": now, "kind": "tree_resume", "detail": payload.get("builder") or ""}',
      'ef = events_file(cfg.state_dir, t.id)',
      'ef.parent.mkdir(parents=True, exist_ok=True)',
      'with ef.open("a", encoding="utf-8") as fh:',
      '    fh.write(json.dumps(new_event, ensure_ascii=False) + "\\n")',
      'tf = tree_file(cfg.state_dir, t.id)',
      // A temp name of its own (pid + thread): two requests at once both wrote "<id>.json.tmp", and the later
      // os.replace found it gone (FileNotFoundError, a 503 for a change that was half written).
      'atomic_write_json(tf, t.to_dict())',
      'updated_events = read_events(cfg.state_dir, t.id)[-500:]',
      'print(json.dumps({"ok": True, "tree": t.to_dict(), "events": updated_events}, ensure_ascii=False))',
    ].join('\n');

    const prep = await runRatCorePython<{
      ok: boolean;
      missing?: boolean;
      busy?: boolean;
      error?: string;
      tree?: unknown;
      events?: unknown[];
    }>(prepareScript, { id, builder }, 8000);

    if (!prep.ok) {
      res.status(503).json({ ok: false, error: prep.reason });
      return;
    }
    if (prep.data.missing) {
      res.status(404).json({ ok: false, error: prep.data.error || 'Tree not found.' });
      return;
    }
    if (prep.data.busy) {
      res.status(409).json({ ok: false, error: prep.data.error || `Tree "${id}" is already running.` });
      return;
    }

    const started = startTreeBackgroundResume(id, builder);
    if (!started.ok) {
      res.status(started.statusCode).json({ ok: false, error: started.error });
      return;
    }

    res.status(202).json({
      ok: true,
      started: true,
      treeId: id,
      webManagedRunning: true,
      tree: prep.data.tree,
      events: prep.data.events,
    });
  });

  // 2. Pause or cancel a running /tree run
  app.post('/api/rat-core/trees/:id/cancel', async (req, res) => {
    const id = String(req.params.id || '');
    if (!TREE_ID_RE.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    invalidateAround(cache, res, CHAT_VIEW_KEYS);

    const body = (req.body ?? {}) as { mode?: unknown };
    const mode = body.mode === 'cancel' ? 'cancelled' : 'paused';
    const stoppedProcess = runnerManager.cancelTree(id);

    const script = [
      'import json, os, sys, time',
      'from rat.config import load_config',
      'from rat.tree import events_file, load_tree, read_events, tree_file',
      'from rat.jsonio import atomic_write_json',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'try:',
      '    t = load_tree(cfg.state_dir, payload["id"])',
      'except FileNotFoundError as exc:',
      '    print(json.dumps({"ok": False, "missing": True, "error": str(exc)}))',
      '    raise SystemExit(0)',
      'target_status = "cancelled" if payload.get("targetStatus") == "cancelled" else "paused"',
      'detail = "Paused from RAT Desk" if target_status == "paused" else "Cancelled from RAT Desk"',
      // A run in another process (rat tree in a terminal) holds the run lock and saves its own copy of the tree on
      // every event: a status written here was undone by its next save. Ask it to stop instead (it polls a stop
      // file), and edit the tree only once the lock is ours.
      'from rat.tree import StillRunning, clear_stop_request, request_stop, running_lock',
      'deadline = time.time() + float(payload.get("waitSeconds") or 4)',
      'asked = False',
      'while True:',
      '    _held = running_lock(cfg.state_dir, t.id)',
      '    try:',
      '        _held.__enter__()  # released when this process exits',
      '        break',
      '    except StillRunning:',
      '        if not asked:',
      '            request_stop(cfg.state_dir, t.id, target_status, detail)',
      '            asked = True',
      '        if time.time() >= deadline:  # still running: it stops at its next step; the run saves the status',
      '            t = load_tree(cfg.state_dir, t.id)',
      '            print(json.dumps({"ok": True, "pending": True, "tree": t.to_dict(), "events": read_events(cfg.state_dir, t.id)[-500:]}, ensure_ascii=False))',
      '            raise SystemExit(0)',
      '        time.sleep(0.2)',
      'clear_stop_request(cfg.state_dir, t.id)  # the run has ended (or never took it): nothing is left to stop',
      't = load_tree(cfg.state_dir, t.id)  # read again under the lock: the run may have saved its end',
      'events = read_events(cfg.state_dir, t.id)',
      'if t.status == target_status or (t.phase == "end" and t.status in ("done", "unverified")):',
      '    # the run stopped itself on the request, or finished first: a finished tree is not relabelled',
      '    print(json.dumps({"ok": True, "tree": t.to_dict(), "events": events[-500:]}, ensure_ascii=False))',
      '    raise SystemExit(0)',
      'now = time.time()',
      't.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1',
      't.updated = now',
      't.status = target_status',
      'for n in [t.root, *t.nodes]:',
      '    if n.status == "running":',
      '        n.status = "waiting"',
      'new_event = {"seq": t.seq, "ts": now, "kind": "tree_end", "tree_status": target_status, "detail": detail}',
      'ef = events_file(cfg.state_dir, t.id)',
      'ef.parent.mkdir(parents=True, exist_ok=True)',
      'with ef.open("a", encoding="utf-8") as fh:',
      '    fh.write(json.dumps(new_event, ensure_ascii=False) + "\\n")',
      'tf = tree_file(cfg.state_dir, t.id)',
      // A temp name of its own (pid + thread): two requests at once both wrote "<id>.json.tmp", and the later
      // os.replace found it gone (FileNotFoundError, a 503 for a change that was half written).
      'atomic_write_json(tf, t.to_dict())',
      'updated_events = read_events(cfg.state_dir, t.id)[-500:]',
      'print(json.dumps({"ok": True, "tree": t.to_dict(), "events": updated_events}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython<{
      ok: boolean;
      missing?: boolean;
      pending?: boolean;
      error?: string;
      tree?: unknown;
      events?: unknown[];
    }>(script, { id, targetStatus: mode }, 8000);

    if (!result.ok) {
      res.status(503).json({ ok: false, stoppedProcess, error: result.reason });
      return;
    }
    if (result.data.missing) {
      res.status(404).json({ ok: false, stoppedProcess, error: result.data.error || 'Tree not found.' });
      return;
    }

    // pending: a run in another process took the request but has not reached a point where it can stop yet.
    res.status(result.data.pending ? 202 : 200).json({
      ok: true,
      stoppedProcess,
      pending: Boolean(result.data.pending),
      webManagedRunning: false,
      tree: result.data.tree,
      events: result.data.events,
    });
  });

  // 3. Structured zero-typing decision for a needs_you gate (approve / decline)
  app.post('/api/rat-core/trees/:id/decide', async (req, res) => {
    const id = String(req.params.id || '');
    if (!TREE_ID_RE.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    invalidateAround(cache, res, CHAT_VIEW_KEYS);

    const body = (req.body ?? {}) as {
      decision?: unknown;
      kind?: unknown;
      nodeId?: unknown;
      note?: unknown;
      resume?: unknown;
    };

    const decision = typeof body.decision === 'string' ? body.decision.trim().toLowerCase() : '';
    if (!VALID_DECISIONS.has(decision)) {
      res.status(400).json({ ok: false, error: 'Decision must be "approve" or "decline".' });
      return;
    }

    const rawKind = typeof body.kind === 'string' && body.kind.trim() ? body.kind.trim().toLowerCase() : 'question';
    if (!VALID_GATE_KINDS.has(rawKind)) {
      res.status(400).json({ ok: false, error: 'Kind must be "budget", "quota", or "question".' });
      return;
    }

    const rawNodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : '';
    if (rawNodeId && !NODE_ID_RE.test(rawNodeId)) {
      res.status(400).json({ ok: false, error: 'Invalid node id.' });
      return;
    }

    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > MAX_NOTE_CHARS) {
      res.status(400).json({ ok: false, error: `Note exceeds ${MAX_NOTE_CHARS} characters.` });
      return;
    }
    if (note) {
      const secretErr = secretRefusal(note);
      if (secretErr) {
        res.status(400).json({ ok: false, error: secretErr });
        return;
      }
    }

    const shouldResume = decision === 'approve' && body.resume !== false;

    const script = [
      'import json, os, sys, time',
      'from rat.config import load_config',
      'from rat.tree import events_file, load_tree, read_events, tree_file',
      'from rat.jsonio import atomic_write_json',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'try:',
      '    t = load_tree(cfg.state_dir, payload["id"])',
      'except FileNotFoundError as exc:',
      '    print(json.dumps({"ok": False, "missing": True, "error": str(exc)}))',
      '    raise SystemExit(0)',
      // A run in another process (rat tree in a terminal) holds this lock and saves its own copy of the tree on every
      // event: an edit made here was undone by its next save, and both handed out the same event seq.
      'from rat.tree import StillRunning, running_lock',
      '_held = running_lock(cfg.state_dir, t.id)',
      'try:',
      '    _held.__enter__()  # released when this process exits',
      'except StillRunning:',
      '    print(json.dumps({"ok": False, "busy": True, "error": f"Tree {t.id} is running in another process (rat tree in a terminal?). Answer it there, or stop that run first."}))',
      '    raise SystemExit(0)',
      't = load_tree(cfg.state_dir, t.id)  # read again under the lock',
      'events = read_events(cfg.state_dir, t.id)',
      'target_node = str(payload.get("nodeId") or "").strip()',
      'if not target_node:',
      '    open_by_node = {}',
      '    for ev in events:',
      '        k = str(ev.get("node") or "root")',
      '        if ev.get("kind") == "needs_you":',
      '            open_by_node[k] = ev',
      '        elif ev.get("kind") == "answered":',
      '            open_by_node.pop(k, None)',
      '    if open_by_node:',
      '        target_node = sorted(open_by_node.items(), key=lambda item: int(item[1].get("seq", 0)))[-1][0]',
      '    else:',
      '        target_node = "root"',
      'decision = payload["decision"]',
      'kind = payload["kind"]',
      'note = payload.get("note") or ""',
      'now = time.time()',
      'seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0))',
      'new_events = []',
      'if decision == "approve":',
      '    if kind == "budget":',
      '        t.budget.max_usd = round(max(1.0, float(t.budget.max_usd or 1.0)) * 2.0, 2)',
      '        t.budget.max_tokens = int(max(10000, int(t.budget.max_tokens or 10000)) * 2)',
      '        seq += 1',
      '        new_events.append({"seq": seq, "ts": now, "kind": "budget_raised", "node": target_node, "detail": f"Raised cap to ${t.budget.max_usd:.2f}"})',
      '    detail = note or ("Approved budget increase" if kind == "budget" else ("Approved quota override" if kind == "quota" else "Approved"))',
      '    seq += 1',
      '    new_events.append({"seq": seq, "ts": now, "kind": "answered", "node": target_node, "detail": detail})',
      '    for n in [t.root, *t.nodes]:',
      '        if n.id == target_node and n.status == "needs_you":',
      '            n.status = "waiting"',
      '    if t.status == "needs_you" and not any(n.status == "needs_you" for n in [t.root, *t.nodes]):',
      '        t.status = "running" if payload.get("shouldResume") else "paused"',
      'else:',
      '    detail = note or "Declined and paused"',
      '    seq += 1',
      '    new_events.append({"seq": seq, "ts": now, "kind": "answered", "node": target_node, "detail": detail})',
      '    t.status = "paused"',
      't.seq = seq',
      't.updated = now',
      'ef = events_file(cfg.state_dir, t.id)',
      'ef.parent.mkdir(parents=True, exist_ok=True)',
      'with ef.open("a", encoding="utf-8") as fh:',
      '    for ev in new_events:',
      '        fh.write(json.dumps(ev, ensure_ascii=False) + "\\n")',
      'tf = tree_file(cfg.state_dir, t.id)',
      // A temp name of its own (pid + thread): two requests at once both wrote "<id>.json.tmp", and the later
      // os.replace found it gone (FileNotFoundError, a 503 for a change that was half written).
      'atomic_write_json(tf, t.to_dict())',
      'updated_events = read_events(cfg.state_dir, t.id)[-500:]',
      'print(json.dumps({"ok": True, "tree": t.to_dict(), "events": updated_events}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython<{
      ok: boolean;
      missing?: boolean;
      error?: string;
      tree?: unknown;
      events?: unknown[];
    }>(script, { id, decision, kind: rawKind, nodeId: rawNodeId, note, shouldResume }, 8000);

    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    if (result.data.missing) {
      res.status(404).json({ ok: false, error: result.data.error || 'Tree not found.' });
      return;
    }
    if ((result.data as { busy?: boolean }).busy) {
      res.status(409).json({ ok: false, error: result.data.error || `Tree "${id}" is running in another process.` });
      return;
    }

    if (decision === 'decline') {
      runnerManager.cancelTree(id);
    }

    let resumed = false;
    if (shouldResume && !runnerManager.isRunning(id)) {
      const startRes = startTreeBackgroundResume(id, null);
      resumed = startRes.ok;
    }

    res.json({
      ok: true,
      resumed,
      webManagedRunning: runnerManager.isRunning(id),
      tree: result.data.tree,
      events: result.data.events,
    });
  });

  // 4. Patch a single node (retry, override lane, edit goal/check, or skip)
  app.patch('/api/rat-core/trees/:id/nodes/:nodeId', async (req, res) => {
    const id = String(req.params.id || '');
    const nodeId = String(req.params.nodeId || '');
    if (!TREE_ID_RE.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    if (!NODE_ID_RE.test(nodeId)) {
      res.status(400).json({ ok: false, error: 'Invalid node id.' });
      return;
    }

    if (runnerManager.isRunning(id)) {
      res.status(409).json({ ok: false, error: 'Pause the run before modifying or retrying a step.' });
      return;
    }

    const body = (req.body ?? {}) as {
      goal?: unknown;
      check?: unknown;
      lane?: unknown;
      status?: unknown;
      retry?: unknown;
      resume?: unknown;
    };

    const patch: {
      goal?: string;
      check?: string;
      lane?: string;
      status?: string;
      retry?: boolean;
    } = {};

    if (body.goal !== undefined) {
      if (typeof body.goal !== 'string' || !body.goal.trim()) {
        res.status(400).json({ ok: false, error: 'Goal must be a non-empty string.' });
        return;
      }
      const cleanGoal = body.goal.trim();
      if (cleanGoal.length > MAX_GOAL_CHARS) {
        res.status(400).json({ ok: false, error: `Goal exceeds ${MAX_GOAL_CHARS} characters.` });
        return;
      }
      const secretErr = secretRefusal(cleanGoal);
      if (secretErr) {
        res.status(400).json({ ok: false, error: secretErr });
        return;
      }
      patch.goal = cleanGoal;
    }

    if (body.check !== undefined) {
      if (typeof body.check !== 'string') {
        res.status(400).json({ ok: false, error: 'Check must be a string.' });
        return;
      }
      const cleanCheck = body.check.trim();
      if (cleanCheck.length > MAX_CHECK_CHARS) {
        res.status(400).json({ ok: false, error: `Check exceeds ${MAX_CHECK_CHARS} characters.` });
        return;
      }
      patch.check = cleanCheck;
    }

    if (body.lane !== undefined) {
      if (typeof body.lane !== 'string') {
        res.status(400).json({ ok: false, error: 'Lane must be a string.' });
        return;
      }
      const cleanLane = body.lane.trim().toLowerCase();
      if (cleanLane && cleanLane !== 'auto' && !ALLOWED_RAT_CORE_AGENTS.has(cleanLane)) {
        res.status(400).json({ ok: false, error: `Unknown lane "${body.lane}".` });
        return;
      }
      patch.lane = cleanLane === 'auto' ? '' : cleanLane;
    }

    if (body.status !== undefined) {
      if (typeof body.status !== 'string' || !VALID_PATCH_STATUSES.has(body.status.trim().toLowerCase())) {
        res.status(400).json({ ok: false, error: 'Status must be "waiting" or "skipped".' });
        return;
      }
      patch.status = body.status.trim().toLowerCase();
    }

    if (body.retry === true) {
      patch.retry = true;
      patch.status = 'waiting';
    }

    if (Object.keys(patch).length === 0) {
      res.status(400).json({ ok: false, error: 'No valid node changes provided.' });
      return;
    }

    const shouldResume = body.resume === true;

    const script = [
      'import json, os, sys, time',
      'from rat.config import load_config',
      'from rat.tree import events_file, load_tree, read_events, tree_file',
      'from rat.jsonio import atomic_write_json',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'try:',
      '    t = load_tree(cfg.state_dir, payload["id"])',
      'except FileNotFoundError as exc:',
      '    print(json.dumps({"ok": False, "missing": True, "error": str(exc)}))',
      '    raise SystemExit(0)',
      // runnerManager.isRunning sees only runs this server started; a `rat tree` in a terminal holds the run lock and
      // saves its own copy of the tree on every event, undoing an edit made here.
      'from rat.tree import StillRunning, running_lock',
      '_held = running_lock(cfg.state_dir, t.id)',
      'try:',
      '    _held.__enter__()  # released when this process exits',
      'except StillRunning:',
      '    print(json.dumps({"ok": False, "busy": True, "error": f"Tree {t.id} is running in another process (rat tree in a terminal?). Pause it first."}))',
      '    raise SystemExit(0)',
      't = load_tree(cfg.state_dir, t.id)  # read again under the lock',
      'target = None',
      'for n in [t.root, *t.nodes]:',
      '    if n.id == payload["nodeId"]:',
      '        target = n',
      '        break',
      'if target is None:',
      '    print(json.dumps({"ok": False, "missingNode": True, "error": "Step not found."}))',
      '    raise SystemExit(0)',
      'p = payload["patch"]',
      'changes = []',
      'if "goal" in p:',
      '    target.goal = p["goal"]',
      '    changes.append("goal updated")',
      'if "check" in p:',
      '    target.check = p["check"]',
      '    changes.append("check updated")',
      'if "lane" in p:',
      '    target.lane = p["lane"]',
      '    changes.append(f"lane={p[\'lane\'] or \'auto\'}")',
      'if p.get("retry"):',
      '    target.status = "waiting"',
      '    target.error_lines = []',
      '    target.result = ""',
      '    changes.append("queued for retry")',
      'elif "status" in p:',
      '    target.status = p["status"]',
      '    changes.append(f"status={p[\'status\']}")',
      'if target.status == "waiting" and t.status in ("failed", "stopped", "cancelled"):',
      '    t.status = "running" if payload.get("shouldResume") else "paused"',
      'elif target.status == "waiting" and payload.get("shouldResume"):',
      '    t.status = "running"',
      'events = read_events(cfg.state_dir, t.id)',
      'now = time.time()',
      't.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1',
      't.updated = now',
      'new_event = {"seq": t.seq, "ts": now, "kind": "node_updated", "node": target.id, "detail": ", ".join(changes)}',
      'ef = events_file(cfg.state_dir, t.id)',
      'ef.parent.mkdir(parents=True, exist_ok=True)',
      'with ef.open("a", encoding="utf-8") as fh:',
      '    fh.write(json.dumps(new_event, ensure_ascii=False) + "\\n")',
      'tf = tree_file(cfg.state_dir, t.id)',
      // A temp name of its own (pid + thread): two requests at once both wrote "<id>.json.tmp", and the later
      // os.replace found it gone (FileNotFoundError, a 503 for a change that was half written).
      'atomic_write_json(tf, t.to_dict())',
      'updated_events = read_events(cfg.state_dir, t.id)[-500:]',
      'print(json.dumps({"ok": True, "tree": t.to_dict(), "events": updated_events}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython<{
      ok: boolean;
      missing?: boolean;
      missingNode?: boolean;
      busy?: boolean;
      error?: string;
      tree?: unknown;
      events?: unknown[];
    }>(script, { id, nodeId, patch, shouldResume }, 8000);

    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    if (result.data.busy) {
      res.status(409).json({ ok: false, error: result.data.error || 'Pause the run before modifying or retrying a step.' });
      return;
    }
    if (result.data.missing || result.data.missingNode) {
      res.status(404).json({ ok: false, error: result.data.error || 'Not found.' });
      return;
    }

    let resumed = false;
    if (shouldResume) {
      const builder = patch.lane && patch.lane.length > 0 ? patch.lane : null;
      const startRes = startTreeBackgroundResume(id, builder);
      resumed = startRes.ok;
    }

    res.json({
      ok: true,
      resumed,
      webManagedRunning: runnerManager.isRunning(id),
      tree: result.data.tree,
      events: result.data.events,
    });
  });
}
