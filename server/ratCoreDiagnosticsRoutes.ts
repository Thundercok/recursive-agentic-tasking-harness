import type { Express } from 'express';
import { ALLOWED_RAT_CORE_AGENTS, MODEL, SAFE_TASK_ID_RE } from './env.ts';
import { secretRefusal } from './secretGuard.ts';
import { getGeminiApiKey } from './gemini.ts';
import { createEmptyDietLedger, mergeDietLedgers, type TokenDietLedger } from '../src/engine/tokenDiet.ts';
import { buildStubCoreStatus, isStubModeEnabled } from './stubMode.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';
import { defaultTreeRunnerManager } from './treeRunnerManager.ts';

export function registerRatCoreDiagnosticsRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython } = executors;

  // 1. Probe rat runtimes, quotas, 5-signal chat health & token diet savings
  app.get('/api/rat-core/status', async (_req, res) => {
    if (isStubModeEnabled()) {
      res.json(buildStubCoreStatus(createEmptyDietLedger()));
      return;
    }

    const script = [
      'import json',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
      'from rat.engine import WakeupEngine',
      'cfg = load_config()',
      'eng = WakeupEngine(cfg)',
      'runtimes = eng.probe_runtimes()',
      'route = None',
      // Why there is no route (no agent CLI on PATH, a bad RAT_ORDER): it used to be swallowed.
      'route_error = None',
      'try:',
      '    dec = eng.choose_agent(runtimes=runtimes)',
      '    route = {"agent": dec.agent, "reason": dec.reason, "triaged_local": dec.triaged_local}',
      'except Exception as exc:',
      '    route = None',
      '    route_error = str(exc) or type(exc).__name__',
      'credits = eng.store.read_credits()',
      'state = eng.store.load_state()',
      'workdir = Path(".").resolve()',
      'cid = eng.store.get_active_chat(workdir, state)',
      'turns = eng.store.load_turns(workdir, chat_id=cid)',
      'chat_health = None',
      'try:',
      '    h = eng.assess_chat_health(turns, lane=(route["agent"] if route else None))',
      '    chat_health = {',
      '        "level": h.level,',
      '        "score": int(h.score),',
      '        "syndrome": h.syndrome,',
      '        "reason": h.reason,',
      '        "prescription": h.prescription,',
      '        "recommended_cmd": h.recommended_cmd,',
      '        "burn_per_turn": int(h.burn_per_turn),',
      '        "est_turns_left": h.est_turns_left,',
      '        "signal_pct": int(h.signal_pct),',
      '        "cache_hit_pct": h.cache_hit_pct,',
      '        "turn_count": int(h.turns),',
      '        "tokens_used": int(h.last_tokens),',
      '        "token_cap": int(h.token_cap),',
      '    }',
      'except Exception:',
      '    chat_health = None',
      'ds = state.diet_stats if isinstance(state.diet_stats, dict) else {}',
      'evs = state.diet_events if isinstance(state.diet_events, list) else []',
      'diet_buckets = {',
      '    "lean_saved_tokens": int(ds.get("lean_saved_tokens") or 0),',
      '    "cache_read_tokens": int(ds.get("cache_read_tokens") or 0),',
      '    "dedup_saved_tokens": int(ds.get("dedup_saved_tokens") or 0),',
      '    "slice_saved_tokens": int(ds.get("slice_saved_tokens") or 0),',
      '    "radar_saved_tokens": int(ds.get("radar_saved_tokens") or 0),',
      '    "log_compress_saved_tokens": int(ds.get("log_compress_saved_tokens") or 0),',
      '    "local_intercept_saved_tokens": int(ds.get("local_intercept_saved_tokens") or 0),',
      '    "handoff_saved_tokens": int(ds.get("handoff_saved_tokens") or 0),',
      '}',
      'diet_savings = {',
      '    **diet_buckets,',
      '    "baseline_input_tokens": int(ds.get("baseline_input_tokens") or 0),',
      '    "total_saved_tokens": sum(diet_buckets.values()),',
      '    "diet_paused": bool(getattr(state, "diet_paused", False)),',
      '    "recent_events": evs[-20:],',
      '}',
      'def _eta(name):',
      '    try:',
      '        return eng.store.quota_eta(name)',
      '    except Exception:',
      '        return None',
      'print(json.dumps({',
      '    "available": True,',
      '    "auto_triage": bool(cfg.auto_triage),',
      '    "local_model": cfg.local_model,',
      '    "credits": credits,',
      '    "lean_mode": bool(getattr(state, "lean_mode", True)),',
      '    "assist_mode": bool(getattr(state, "assist_mode", True)),',
      '    "route": route,',
      '    "route_error": route_error,',
      '    "chat_health": chat_health,',
      '    "diet_savings": diet_savings,',
      '    "runtimes": [{',
      '        "name": r.name,',
      '        "available": r.available,',
      '        "healthy": r.healthy,',
      '        "note": r.note,',
      '        "d7_rem": r.d7_rem,',
      '        "h5_rem": r.h5_rem,',
      '        "quota_source": r.quota_source,',
      '        "quota_age_seconds": r.quota_age_seconds,',
      '        "eta_seconds": _eta(r.name),',
      '    } for r in runtimes],',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, {}, 8000);
    const hasGeminiApi = Boolean(getGeminiApiKey());

    if (!result.ok) {
      if (hasGeminiApi) {
        // Gemini stands in, but say why the local lanes are gone.
        res.json({
          available: true,
          reason: `Local rat unavailable: ${result.reason}`,
          auto_triage: false,
          local_model: MODEL,
          credits: null,
          lean_mode: true,
          assist_mode: true,
          chat_health: null,
          diet_savings: createEmptyDietLedger(),
          route: {
            agent: 'gemini',
            reason: `Server Gemini API (${MODEL}); local rat unavailable: ${result.reason}`,
            triaged_local: false,
          },
          runtimes: [
            {
              name: 'gemini',
              available: true,
              healthy: true,
              note: `Gemini API (${MODEL})`,
              d7_rem: null,
              h5_rem: null,
              quota_source: 'api',
              quota_age_seconds: null,
              eta_seconds: null,
            },
          ],
        });
        return;
      }
      res.json({
        available: false,
        reason: result.reason,
        diet_savings: createEmptyDietLedger(),
        runtimes: [],
        route: null,
      });
      return;
    }

    const data = result.data as {
      available?: boolean;
      diet_savings?: Partial<TokenDietLedger> | null;
      route?: { agent?: string; reason?: string; triaged_local?: boolean } | null;
      runtimes?: Array<{
        name: string;
        available: boolean;
        healthy: boolean;
        note: string;
        d7_rem: number | null;
        h5_rem: number | null;
        quota_source: string;
        quota_age_seconds: number | null;
        eta_seconds?: number | null;
      }>;
      [key: string]: unknown;
    };

    // The desk keeps no diet ledger of its own; only rat's, normalized to the full shape.
    const ratDiet = mergeDietLedgers(createEmptyDietLedger(), data.diet_savings);
    ratDiet.diet_paused = Boolean(data.diet_savings?.diet_paused);
    data.diet_savings = ratDiet;

    if (hasGeminiApi && Array.isArray(data.runtimes)) {
      const existingGemini = data.runtimes.find((r) => r.name === 'gemini');
      if (existingGemini && !existingGemini.available) {
        existingGemini.available = true;
        existingGemini.healthy = true;
        existingGemini.note = `Gemini API (${MODEL})`;
        existingGemini.quota_source = 'api';
      } else if (!existingGemini) {
        data.runtimes.push({
          name: 'gemini',
          available: true,
          healthy: true,
          note: `Gemini API (${MODEL})`,
          d7_rem: null,
          h5_rem: null,
          quota_source: 'api',
          quota_age_seconds: null,
          eta_seconds: null,
        });
      }

      const routedRuntime = data.route?.agent
        ? data.runtimes.find((r) => r.name === data.route?.agent)
        : null;
      if (!data.route || !routedRuntime?.available) {
        data.route = {
          agent: 'gemini',
          reason: `Server Gemini API (${MODEL})`,
          triaged_local: false,
        };
      }
    }

    res.json(data);
  });

  // 1b. Live model catalog from rat.models
  app.get('/api/rat-core/models', async (req, res) => {
    const rawAgent =
      typeof req.query.agent === 'string' && req.query.agent.trim()
        ? req.query.agent.trim().toLowerCase()
        : 'agy-claude';
    // An unknown agent used to get agy-claude's list back, labelled agy-claude.
    if (!ALLOWED_RAT_CORE_AGENTS.has(rawAgent)) {
      res.status(400).json({
        ok: false,
        available: true,
        agent: rawAgent,
        models: [],
        error: `Unknown agent "${rawAgent}". Known agents: ${[...ALLOWED_RAT_CORE_AGENTS].join(', ')}.`,
      });
      return;
    }
    const agent = rawAgent;

    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
      'from rat.models import models_for_agent',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'agent = str(payload.get("agent") or "agy-claude")',
      'cfg = load_config()',
      'opts = models_for_agent(agent, cfg.state_dir)',
      'print(json.dumps({"ok": True, "available": True, "agent": agent, "models": [{"slug": s, "label": l} for s, l in opts]}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, { agent }, 6000);
    if (!result.ok) {
      res.json({ ok: false, available: false, agent, models: [], reason: result.reason });
      return;
    }
    res.json(result.data);
  });

  // 3. Read recent append-only runlog.jsonl entries
  app.get('/api/rat-core/history', async (req, res) => {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(80, Math.floor(rawLimit))) : 25;
    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
      'from rat.runlog import read_entries',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'limit = max(1, min(80, int(payload.get("limit") or 25)))',
      'cfg = load_config()',
      'entries = read_entries(cfg.runlog_file, last=limit)',
      'recent = list(reversed(entries[-limit:]))',
      'print(json.dumps({"available": True, "entries": [{',
      '    "task_id": e.task_id,',
      '    "agent": e.agent,',
      '    "version": e.version,',
      '    "tokens": e.tokens,',
      '    "seconds": round(float(e.seconds), 2),',
      '    "verdict": e.verdict,',
      '    "raw_log_paths": list(e.raw_log_paths),',
      '    "timestamp": e.timestamp,',
      '} for e in recent]}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, { limit }, 6000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, entries: [] });
      return;
    }
    res.json(result.data);
  });

  // 4. Strictly confined raw log & diff preview (only inside cfg.raw_dir)
  app.get('/api/rat-core/raw', async (req, res) => {
    const taskId = typeof req.query.taskId === 'string' ? req.query.taskId.trim() : '';
    if (!taskId || !SAFE_TASK_ID_RE.test(taskId) || taskId.includes('..')) {
      res.status(400).json({ ok: false, error: 'Invalid taskId.' });
      return;
    }
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'task_id = str(payload.get("taskId") or "").strip()',
      'cfg = load_config()',
      'base_dir = cfg.raw_dir.resolve()',
      'target = (base_dir / f"{task_id}.json").resolve()',
      'if not str(target).startswith(str(base_dir) + "/") and target != base_dir:',
      '    print(json.dumps({"ok": False, "error": "Path outside raw_dir rejected"}))',
      '    sys.exit(0)',
      'if not target.is_file():',
      '    print(json.dumps({"ok": False, "error": "Raw log not found"}))',
      '    sys.exit(0)',
      // A log cut short came back as "json.decoder.JSONDecodeError: Expecting value ..." with 200.
      'try:',
      '    raw = json.loads(target.read_text(encoding="utf-8", errors="ignore"))',
      'except ValueError as exc:',
      '    raw = exc',
      'if not isinstance(raw, dict):',
      '    why = f"it is not valid JSON ({raw})" if isinstance(raw, ValueError) else "it is not a JSON object"',
      '    print(json.dumps({"ok": False, "unreadable": True, "error": f"Raw log for task {task_id} cannot be read: {why}. File: {target}"}, ensure_ascii=False))',
      '    sys.exit(0)',
      'diff_txt = read_diff(raw, base_dir)',
      'print(json.dumps({',
      '    "ok": True,',
      '    "task_id": raw.get("task_id", task_id),',
      '    "agent": raw.get("agent", ""),',
      '    "version": raw.get("version", ""),',
      '    "verdict": raw.get("verdict", "low"),',
      '    "exit_code": raw.get("exit_code", 0),',
      '    "task": str(raw.get("task") or "")[:1200],',
      '    "stdout": str(raw.get("stdout") or "")[:16000],',
      '    "stderr": str(raw.get("stderr") or "")[:4000],',
      '    "diff": "(diff was cleaned)" if diff_txt is None else str(diff_txt)[:20000],',
      '    "unsupported_claims": raw.get("unsupported_claims") or [],',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, { taskId }, 6000);
    if (!result.ok) {
      res.json({ ok: false, error: result.reason });
      return;
    }
    const data = result.data as { ok?: boolean; error?: unknown; unreadable?: unknown };
    if (data.ok === false && data.unreadable === true) {
      res.status(500).json({ ok: false, error: data.error });
      return;
    }
    if (data.ok === false && data.error === 'Raw log not found') {
      res.status(404).json({ ...data, error: `Raw log not found for task "${taskId}" (it may have been pruned).` });
      return;
    }
    res.json(result.data);
  });

  // 5. /tree runs, read-only: the list, and one tree with its ordered event log after a seq (poll while it runs)
  app.get('/api/rat-core/trees', async (_req, res) => {
    const script = [
      'import json',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
      'from rat.tree import list_trees',
      'cfg = load_config()',
      'print(json.dumps({"available": True, "trees": [{',
      '    "id": t.id, "goal": t.goal.splitlines()[0][:200] if t.goal else "", "status": t.status,',
      '    "phase": t.phase, "spent_usd": t.budget.spent_usd, "spent_tokens": t.budget.spent_tokens,',
      '    "leaves": len(t.leaves()), "done": sum(1 for n in t.leaves() if n.status == "done"),',
      '    "updated": t.updated, "created": t.created,',
      '} for t in list_trees(cfg.state_dir, limit=30)]}, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, {}, 6000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, trees: [] });
      return;
    }
    res.json(result.data);
  });

  app.get('/api/rat-core/trees/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[a-f0-9]{4,32}$/.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    const rawAfter = Number(req.query.after);
    const after = Number.isFinite(rawAfter) && rawAfter > 0 ? Math.floor(rawAfter) : 0;
    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
      'from rat.tree import load_tree, read_events',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'try:',
      '    t = load_tree(cfg.state_dir, payload["id"])',
      'except FileNotFoundError as exc:',
      '    print(json.dumps({"ok": False, "missing": True, "error": str(exc)}))',
      '    raise SystemExit(0)',
      'after = int(payload.get("after") or 0)',
      'events = [e for e in read_events(cfg.state_dir, t.id) if int(e.get("seq", 0)) > after]',
      'print(json.dumps({"ok": True, "tree": t.to_dict(), "events": events[-500:]}, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { id, after }, 6000);
    if (!result.ok) {
      res.status(500).json({ ok: false, error: result.reason });
      return;
    }
    const data = result.data as { ok: boolean; missing?: boolean; webManagedRunning?: boolean };
    if (data.ok && !data.missing) {
      data.webManagedRunning = defaultTreeRunnerManager.isRunning(id);
    }
    res.status(data.missing ? 404 : 200).json(data);
  });

  // A project's open chats, where each is in its turn, and which of them touch the same code. `?project=` is the folder
  // name or path of a project RAT knows; without it, the project last used in RAT. The shape is the web app's
  // BoardSession and SessionCoupling.
  app.get('/api/rat/board', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.slice(0, 1024) : '';
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.board import board, find_project',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
      'from rat.store import WorkspaceStore',
      'wanted = json.loads(sys.stdin.read() or "{}").get("project") or ""',
      'store = WorkspaceStore(load_config())',
      'state = store.load_state()',
      'found = find_project(state, wanted, Path("."))',
      'if found is None:',
      '    print(json.dumps({"available": False, "reason": f"RAT has not worked in a project named {wanted!r}.",',
      '                      "project": wanted, "sessions": [], "couplings": []}, ensure_ascii=False))',
      'else:',
      '    print(json.dumps(board(store, found, state), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { project }, 8000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, project, sessions: [], couplings: [] });
      return;
    }
    res.json(result.data);
  });

  // Five-step process line across all repos RAT knows (grouped by main repo root, including worktrees).
  // Matches `LineData` in src/engine/line.ts.
  app.get('/api/rat/line', async (_req, res) => {
    const script = [
      'import json',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.line import line',
      'from rat.store import WorkspaceStore',
      'store = WorkspaceStore(load_config())',
      'state = store.load_state()',
      'print(json.dumps(line(store, state, fallback=Path(".")), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, {}, 8000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, projects: [] });
      return;
    }
    res.json(result.data);
  });

  // 6. Answer a blocked needs_you question on a saved /tree run
  app.post('/api/rat-core/trees/:id/answer', async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[a-f0-9]{4,32}$/.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid tree id.' });
      return;
    }
    const body = (req.body ?? {}) as { answer?: unknown; nodeId?: unknown };
    const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
    const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim().slice(0, 64) : '';
    if (!answer) {
      res.status(400).json({ ok: false, error: 'Answer cannot be empty.' });
      return;
    }
    if (answer.length > 4000) {
      res.status(400).json({ ok: false, error: 'Answer exceeds 4,000 characters.' });
      return;
    }
    // decide and node patch refuse secrets too; the answer is also written to events.jsonl.
    const secretErr = secretRefusal(answer);
    if (secretErr) {
      res.status(400).json({ ok: false, error: secretErr });
      return;
    }

    const script = [
      'import json, os, sys, time',
      'from rat.config import load_config',
      'from rat.worktree import read_diff',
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
      'now = time.time()',
      't.seq = max(int(t.seq or 0), max((int(ev.get("seq", 0)) for ev in events), default=0)) + 1',
      't.updated = now',
      'new_event = {"seq": t.seq, "ts": now, "kind": "answered", "node": target_node, "detail": payload["answer"]}',
      'for n in [t.root, *t.nodes]:',
      '    if n.id == target_node and n.status == "needs_you":',
      '        n.status = "waiting"',
      'if t.status == "needs_you" and not any(n.status == "needs_you" for n in [t.root, *t.nodes]):',
      '    t.status = "paused"',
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

    const result = await runRatCorePython(script, { id, nodeId, answer }, 8000);
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    const data = result.data as { ok: boolean; missing?: boolean; busy?: boolean };
    res.status(data.missing ? 404 : data.busy ? 409 : 200).json(data);
  });
}
