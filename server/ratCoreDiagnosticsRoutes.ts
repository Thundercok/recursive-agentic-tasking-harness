import type { Express, Response } from 'express';
import { ALLOWED_RAT_CORE_AGENTS, ALLOWED_RAT_EFFORTS, ALLOWED_RAT_MODES, MODEL, SAFE_TASK_ID_RE } from './env.ts';
import { secretRefusal } from './secretGuard.ts';
import { getGeminiApiKey } from './gemini.ts';
import { createEmptyDietLedger, mergeDietLedgers, type TokenDietLedger } from '../src/engine/tokenDiet.ts';
import { buildStubCoreStatus, isStubModeEnabled, streamStubTurn } from './stubMode.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';
import { defaultTreeRunnerManager } from './treeRunnerManager.ts';

/** An agent may work for a long time; RAT's own limits end a turn long before this. */
const TURN_TIMEOUT_MS = 2 * 60 * 60 * 1000;

export function registerRatCoreDiagnosticsRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython, runRatCorePythonStream } = executors;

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
    // `all`: the picker's list, every agent's models in one go.
    if (rawAgent !== 'all' && !ALLOWED_RAT_CORE_AGENTS.has(rawAgent)) {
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
      'def items(a): return [{"slug": s, "label": l} for s, l in models_for_agent(a, cfg.state_dir)]',
      'if agent == "all":',
      '    groups = [{"agent": a, "models": items(a)} for a in ("claude", "agy-gemini", "agy-claude", "agy-orch", "ollama")]',
      '    print(json.dumps({"ok": True, "available": True, "agent": agent, "groups": groups}, ensure_ascii=False))',
      'else:',
      '    print(json.dumps({"ok": True, "available": True, "agent": agent, "models": items(agent)}, ensure_ascii=False))',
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
    const archived = req.query.archived !== '0' && req.query.archived !== 'false';
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.board import board, find_project',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'inp = json.loads(sys.stdin.read() or "{}")',
      'wanted = str(inp.get("project") or "")',
      'inc_arch = bool(inp.get("archived"))',
      'store = WorkspaceStore(load_config())',
      'state = store.load_state()',
      'found = find_project(state, wanted, Path("."), allow_archived_slugs=inc_arch, store=store if inc_arch else None)',
      'if found is None:',
      '    print(json.dumps({"available": False, "reason": f"RAT has not worked in a project named {wanted!r}.",',
      '                      "project": wanted, "sessions": [], "couplings": []}, ensure_ascii=False))',
      'else:',
      '    print(json.dumps(board(store, found, state, include_archived=inc_arch), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { project, archived }, 8000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, project, sessions: [], couplings: [] });
      return;
    }
    res.json(result.data);
  });

  // Five-step process line across all repos RAT knows (grouped by main repo root, including worktrees).
  // Matches `LineData` in src/engine/line.ts.
  app.get('/api/rat/line', async (req, res) => {
    const archived = req.query.archived !== '0' && req.query.archived !== 'false';
    // How many repos' boards to send along, so that the first screen needs one request
    const boards = Math.max(0, Math.min(20, Number.parseInt(String(req.query.boards ?? '0'), 10) || 0));
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.line import line_with_boards',
      'from rat.store import WorkspaceStore',
      'inp = json.loads(sys.stdin.read() or "{}")',
      'store = WorkspaceStore(load_config())',
      'state = store.load_state()',
      'print(json.dumps(line_with_boards(store, state, Path("."), archived=bool(inp.get("archived")), boards=int(inp.get("boards") or 0)), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { archived, boards }, 12000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, projects: [] });
      return;
    }
    res.json(result.data);
  });

  // Add a folder to the projects RAT knows, wherever it is.
  app.post('/api/rat/projects', async (req, res) => {
    const folder: unknown = req.body?.path;
    if (typeof folder !== 'string' || !folder.trim() || folder.length > 2000) {
      res.status(400).json({ ok: false, error: 'Give the path of a folder.' });
      return;
    }
    const script = [
      'import json, sys',
      'from rat.board import add_project',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'try:',
      '    out = {"ok": True, "project": add_project(WorkspaceStore(load_config()), json.loads(sys.stdin.read())["path"])}',
      'except ValueError as exc:',
      '    out = {"ok": False, "error": str(exc)}',
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { path: folder }, 8000);
    if (!result.ok) {
      res.status(502).json({ ok: false, error: result.reason });
      return;
    }
    const added = result.data as { ok: boolean };
    res.status(added.ok ? 200 : 400).json(added);
  });

  // Undo a chat's last turn, in that chat's own project. The diff is RAT's record of the turn, never the caller's.
  app.post('/api/rat/chat/undo', async (req, res) => {
    const { project, chatId } = (req.body ?? {}) as { project?: unknown; chatId?: unknown };
    if (typeof project !== 'string' || !project || typeof chatId !== 'string' || !/^[\w.@-]{1,128}$/.test(chatId)) {
      res.status(400).json({ ok: false, files: [], message: 'project and chatId are required.' });
      return;
    }
    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'from rat.undo_turn import undo_last',
      'inp = json.loads(sys.stdin.read())',
      'print(json.dumps(undo_last(WorkspaceStore(load_config()), inp["project"], inp["chatId"]), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { project, chatId }, 20000);
    if (!result.ok) {
      res.status(502).json({ ok: false, files: [], message: result.reason });
      return;
    }
    res.json(result.data);
  });

  // The project map: its parts and files; one file's inside; and, once per project, a plain line on what each part is for.
  // A read that failed is an error: the page keeps its map and tries again, and does not take it for a folder without files.
  const repoGraph = async (res: Response, call: string, input: Record<string, string>, timeoutMs: number) => {
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat import repo_graph as g',
      'from rat.board import find_project',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'inp = json.loads(sys.stdin.read())',
      'store = WorkspaceStore(load_config())',
      'root = find_project(store.load_state(), inp["project"], Path("."), allow_archived_slugs=True, store=store)',
      'if root is None or not root.is_dir():',
      '    print(json.dumps({"available": False, "reason": "RAT does not know this folder."}))',
      '    raise SystemExit(0)',
      `out = ${call}`,
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython<Record<string, unknown>>(script, input, timeoutMs);
    if (result.ok) res.json(result.data);
    else res.status(502).json({ available: false, reason: result.reason });
  };
  const short = (v: unknown, max: number): string => (typeof v === 'string' && v.length <= max ? v : '');

  app.get('/api/rat/repo-graph', async (req, res) => {
    const project = short(req.query.project, 1024);
    const file = short(req.query.file, 1024);
    if (!project) {
      res.status(400).json({ available: false, reason: 'project is required.' });
      return;
    }
    await repoGraph(res, file ? '{"available": True, "inside": g.inside_file(root, inp["file"])}' : 'g.repo_graph(store, root)', { project, file }, 15000);
  });

  app.post('/api/rat/repo-graph/explain', async (req, res) => {
    const body = (req.body ?? {}) as { project?: unknown; language?: unknown };
    const project = short(body.project, 1024);
    const language = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(short(body.language, 24)) ? String(body.language) : 'en';
    if (!project) {
      res.status(400).json({ available: false, reason: 'project is required.' });
      return;
    }
    const call = '{"available": bool(g.explain(store, root, inp["language"], g.ask_cheap(__import__("rat.engine", fromlist=["WakeupEngine"]).WakeupEngine(store.cfg, store))))}';
    await repoGraph(res, call, { project, language }, 120000);
  });

  // Turns left per usage limit, with the refill time (rat/turns_left.py). 0 tokens.
  app.get('/api/rat/vitals', async (_req, res) => {
    const script = [
      'import json',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'from rat.turns_left import turns_left',
      'cfg = load_config()',
      'print(json.dumps({"available": True, "usage": turns_left(WorkspaceStore(cfg), cfg)}))',
    ].join('\n');
    const result = await runRatCorePython(script, {}, 6000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, usage: [] });
      return;
    }
    res.json(result.data);
  });

  // Live quota sync for both Antigravity (`agy -p /usage`) and Claude (`claude -p ok`), returning fresh turns left.
  app.post('/api/rat/vitals/sync', async (_req, res) => {
    const script = [
      'import json',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'from rat.agy_usage import sync_claude_to_store, sync_to_store',
      'from rat.turns_left import turns_left',
      'cfg = load_config()',
      'store = WorkspaceStore(cfg)',
      'synced = {}',
      'errors = {}',
      'try:',
      '    synced.update({k: list(v) for k, v in sync_to_store(store, timeout=20.0).items()})',
      'except Exception as exc:',
      '    errors["agy"] = str(exc) or type(exc).__name__',
      'try:',
      '    c_res = sync_claude_to_store(store, timeout=30.0)',
      '    if c_res is not None:',
      '        synced["claude"] = list(c_res)',
      'except Exception as exc:',
      '    errors["claude"] = str(exc) or type(exc).__name__',
      'print(json.dumps({"available": True, "synced": synced, "syncError": errors or None, "usage": turns_left(store, cfg)}))',
    ].join('\n');
    const result = await runRatCorePython(script, {}, 40000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, usage: [] });
      return;
    }
    res.json(result.data);
  });

  // Save a pasted/dropped image from the Web Desk dock into RAT's images folder (reuses `rat.images.keep`).
  app.post('/api/rat/images', async (req, res) => {
    const body = (req.body ?? {}) as { dataUrl?: unknown; filename?: unknown };
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const match = /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) {
      res.status(400).json({ ok: false, error: 'Unsupported or missing image data URL.' });
      return;
    }
    const rawExt = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const b64 = match[2].replace(/\s+/g, '');
    if (b64.length > 14_000_000) {
      res.status(413).json({ ok: false, error: 'Image is too large (max 10 MB).' });
      return;
    }
    const script = [
      'import base64, json, sys, tempfile',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.images import keep',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'ext = str(payload.get("ext") or "png")',
      'data = base64.b64decode(str(payload.get("b64") or ""))',
      'cfg = load_config()',
      'with tempfile.TemporaryDirectory() as tmp:',
      '    src = Path(tmp) / f"upload.{ext}"',
      '    src.write_bytes(data)',
      '    kept = keep(src, cfg.state_dir / "images")',
      'if kept is None:',
      '    print(json.dumps({"ok": False, "error": "Image could not be validated."}))',
      'else:',
      '    print(json.dumps({"ok": True, "path": str(kept), "name": kept.name}))',
    ].join('\n');
    const result = await runRatCorePython(script, { ext: rawExt, b64 }, 10000);
    if (!result.ok) {
      res.status(500).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/rat/files', async (req, res) => {
    const body = (req.body ?? {}) as { dataUrl?: unknown; filename?: unknown };
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const filename = typeof body.filename === 'string' ? body.filename : 'document';
    const match = /^data:[^;,]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) {
      res.status(400).json({ ok: false, error: 'Unsupported or missing file data URL.' });
      return;
    }
    const b64 = match[1].replace(/\s+/g, '');
    if (b64.length > 11_500_000) {
      res.status(413).json({ ok: false, error: 'File is too large (max 8 MB).' });
      return;
    }
    const script = [
      'import base64, hashlib, json, re, sys, time',
      'from pathlib import Path',
      'from rat.config import load_config',
      'ALLOWED = {".doc", ".docx", ".pdf", ".xlsx", ".xls", ".csv", ".tsv", ".txt", ".md", ".json", ".rtf", ".odt"}',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'raw_name = Path(str(payload.get("filename") or "file")).name',
      'ext = Path(raw_name).suffix.lower()',
      'if ext not in ALLOWED:',
      '    print(json.dumps({"ok": False, "error": f"Unsupported file type: {ext or raw_name}"}))',
      '    raise SystemExit(0)',
      'data = base64.b64decode(str(payload.get("b64") or ""))',
      'if not data:',
      '    print(json.dumps({"ok": False, "error": "Empty file."}))',
      '    raise SystemExit(0)',
      'stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(raw_name).stem).strip("._-")[:80] or "file"',
      'tag = hashlib.sha256(data[:4096] + str(len(data)).encode()).hexdigest()[:8]',
      'out_dir = load_config().state_dir / "attachments"',
      'out_dir.mkdir(parents=True, exist_ok=True)',
      'out_name = f"{time.strftime(\'%Y%m%d-%H%M%S\')}-{tag}-{stem}{ext}"',
      'dest = out_dir / out_name',
      'dest.write_bytes(data)',
      'print(json.dumps({"ok": True, "path": str(dest), "name": raw_name, "size": len(data)}))',
    ].join('\n');
    const result = await runRatCorePython(script, { filename, b64 }, 15000);
    if (!result.ok) {
      res.status(500).json({ ok: false, error: result.reason });
      return;
    }
    const payload = result.data as { ok?: boolean };
    if (payload.ok === false) {
      res.status(400).json(result.data);
      return;
    }
    res.json(result.data);
  });

  // Live read-only archive over Claude Code chats, Antigravity transcripts, RAT state logs, and repo docs.
  const parseQueryFiles = (raw: unknown): string[] => {
    if (Array.isArray(raw)) {
      return raw
        .flatMap((x) => (typeof x === 'string' ? x.split(',') : []))
        .map((s) => s.trim().slice(0, 260))
        .filter(Boolean)
        .slice(0, 24);
    }
    if (typeof raw === 'string') {
      return raw
        .split(',')
        .map((s) => s.trim().slice(0, 260))
        .filter(Boolean)
        .slice(0, 24);
    }
    return [];
  };

  app.get('/api/rat/archive', async (_req, res) => {
    const script = [
      'import json',
      'from rat.archive import archive_summary',
      'print(json.dumps(archive_summary(), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, {}, 8000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, sources: {}, binnedCount: 0, shelvedCount: 0 });
      return;
    }
    res.json(result.data);
  });

  app.get('/api/rat/archive/entries', async (req, res) => {
    const source = typeof req.query.source === 'string' ? req.query.source.slice(0, 32) : 'all';
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 400) : '';
    const context = typeof req.query.context === 'string' ? req.query.context.slice(0, 1000) : '';
    const repo = typeof req.query.repo === 'string' ? req.query.repo.slice(0, 200) : '';
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.slice(0, 128) : '';
    const visibility = typeof req.query.visibility === 'string' ? req.query.visibility.slice(0, 24) : '';
    const workStatus = typeof req.query.workStatus === 'string' ? req.query.workStatus.slice(0, 24) : '';
    const includeDeep = req.query.includeDeep !== '0' && req.query.includeDeep !== 'false';
    const files = parseQueryFiles(req.query.files);
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 25, 200));
    const script = [
      'import json, sys',
      'from dataclasses import asdict',
      'from rat.archive import list_entries',
      'from rat.archive_state import build_context',
      'p = json.loads(sys.stdin.read() or "{}")',
      'try:',
      '    ctx = build_context(',
      '        query=str(p.get("context") or ""),',
      '        repo=str(p.get("repo") or ""),',
      '        node_id=str(p.get("nodeId") or ""),',
      '        files=p.get("files") if isinstance(p.get("files"), list) else (),',
      '    )',
      '    rows = [asdict(e) for e in list_entries(',
      '        p.get("source"),',
      '        str(p.get("q") or ""),',
      '        int(p.get("limit") or 25),',
      '        context=ctx,',
      '        visibility=str(p.get("visibility") or "") or None,',
      '        work_status=str(p.get("workStatus") or "") or None,',
      '        include_deep_background=bool(p.get("includeDeep", True)),',
      '    )]',
      '    print(json.dumps({"available": True, "entries": rows}, ensure_ascii=False))',
      'except ValueError as exc:',
      '    print(json.dumps({"available": False, "error": str(exc), "entries": []}, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(
      script,
      { source, q: query, context, repo, nodeId, files, visibility, workStatus, includeDeep, limit },
      8000
    );
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, entries: [] });
      return;
    }
    res.json(result.data);
  });

  app.get('/api/rat/archive/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 400) : '';
    if (!query) {
      res.status(400).json({ available: false, error: 'Missing query parameter q.', hits: [] });
      return;
    }
    const source = typeof req.query.source === 'string' ? req.query.source.slice(0, 32) : 'all';
    const context = typeof req.query.context === 'string' ? req.query.context.slice(0, 1000) : '';
    const repo = typeof req.query.repo === 'string' ? req.query.repo.slice(0, 200) : '';
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.slice(0, 128) : '';
    const includeDeep = req.query.includeDeep !== '0' && req.query.includeDeep !== 'false';
    const files = parseQueryFiles(req.query.files);
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 25, 200));
    const script = [
      'import json, sys',
      'from dataclasses import asdict',
      'from rat.archive import search_archive',
      'from rat.archive_state import build_context',
      'p = json.loads(sys.stdin.read() or "{}")',
      'try:',
      '    ctx = build_context(',
      '        query=str(p.get("context") or p.get("q") or ""),',
      '        repo=str(p.get("repo") or ""),',
      '        node_id=str(p.get("nodeId") or ""),',
      '        files=p.get("files") if isinstance(p.get("files"), list) else (),',
      '    )',
      '    hits = [asdict(h) for h in search_archive(',
      '        str(p["q"]),',
      '        p.get("source"),',
      '        int(p.get("limit") or 25),',
      '        context=ctx,',
      '        include_deep_background=bool(p.get("includeDeep", True)),',
      '    )]',
      '    print(json.dumps({"available": True, "hits": hits}, ensure_ascii=False))',
      'except ValueError as exc:',
      '    print(json.dumps({"available": False, "error": str(exc), "hits": []}, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(
      script,
      { q: query, source, context, repo, nodeId, files, includeDeep, limit },
      12000
    );
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, hits: [] });
      return;
    }
    res.json(result.data);
  });

  app.get('/api/rat/archive/read', async (req, res) => {
    const source = typeof req.query.source === 'string' ? req.query.source : '';
    const entryId = typeof req.query.id === 'string' ? req.query.id : '';
    const maxChars = Math.max(200, Math.min(Number(req.query.maxChars) || 8000, 50000));
    const tail = req.query.tail !== '0' && req.query.tail !== 'false';
    if (!source || !entryId) {
      res.status(400).json({ available: false, error: 'Missing source or id parameter.' });
      return;
    }
    const script = [
      'import json, sys',
      'from rat.archive import read_entry',
      'p = json.loads(sys.stdin.read() or "{}")',
      'try:',
      '    data = read_entry(p["source"], p["id"], max_chars=p.get("maxChars", 8000), tail=bool(p.get("tail", True)))',
      '    print(json.dumps({"available": True, **data}, ensure_ascii=False))',
      'except (ValueError, FileNotFoundError) as exc:',
      '    print(json.dumps({"available": False, "error": str(exc)}, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { source, id: entryId, maxChars, tail }, 8000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason });
      return;
    }
    res.json(result.data);
  });

  app.get('/api/rat/archive/state', async (_req, res) => {
    const script = [
      'import json',
      'from rat.archive_state import load_archive_state',
      'from rat.config import load_config',
      'st = load_archive_state(load_config().state_dir).to_dict()',
      'print(json.dumps({"available": True, "items": st["items"], "binnedIds": st["binned_ids"]}, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, {}, 6000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, items: {}, binnedIds: [] });
      return;
    }
    res.json(result.data);
  });

  const handleArchiveMutation = async (
    rawBody: unknown,
    forcedAction?: 'bin' | 'unbin'
  ): Promise<{ status: number; payload: Record<string, unknown> }> => {
    const body = (rawBody ?? {}) as {
      key?: unknown;
      visibility?: unknown;
      workStatus?: unknown;
      work_status?: unknown;
      action?: unknown;
      relatedNodeId?: unknown;
      related_node_id?: unknown;
      repo?: unknown;
      title?: unknown;
    };
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!key || !key.includes(':') || key.length > 512 || key.includes('\0')) {
      return { status: 400, payload: { ok: false, error: 'key must be a valid "<source>:<id>" string.' } };
    }
    const action =
      forcedAction ??
      (body.action === 'bin' || body.action === 'unbin' ? body.action : undefined);
    if (body.action !== undefined && action === undefined) {
      return { status: 400, payload: { ok: false, error: 'action must be "bin" or "unbin".' } };
    }

    const rawVis = typeof body.visibility === 'string' ? body.visibility.trim().toLowerCase() : undefined;
    if (rawVis !== undefined && rawVis !== 'active' && rawVis !== 'shelved') {
      return { status: 400, payload: { ok: false, error: 'visibility must be "active" or "shelved".' } };
    }
    const rawWsVal = body.workStatus !== undefined ? body.workStatus : body.work_status;
    const rawWs = typeof rawWsVal === 'string' ? rawWsVal.trim().toLowerCase() : undefined;
    if (
      rawWs !== undefined &&
      rawWs !== 'open' &&
      rawWs !== 'paused' &&
      rawWs !== 'done' &&
      rawWs !== 'abandoned'
    ) {
      return {
        status: 400,
        payload: { ok: false, error: 'workStatus must be "open", "paused", "done", or "abandoned".' },
      };
    }

    const relVal = body.relatedNodeId !== undefined ? body.relatedNodeId : body.related_node_id;
    const clearRelated = relVal === null;
    const relatedNodeId = typeof relVal === 'string' ? relVal.trim().slice(0, 128) : undefined;
    const repo = typeof body.repo === 'string' ? body.repo.trim().slice(0, 200) : undefined;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 160) : undefined;

    const script = [
      'import json, sys',
      'from rat.archive import bin_entry, set_archive_entry_state, unbin_entry',
      'from rat.archive_state import load_archive_state',
      'from rat.config import load_config',
      'p = json.loads(sys.stdin.read() or "{}")',
      'key = str(p["key"])',
      'act = p.get("action")',
      'out = {}',
      'if p.get("hasMetaUpdate"):',
      '    out.update(set_archive_entry_state(',
      '        key,',
      '        visibility=p.get("visibility"),',
      '        work_status=p.get("workStatus"),',
      '        related_node_id=p.get("relatedNodeId"),',
      '        clear_related_node=bool(p.get("clearRelated")),',
      '        repo=p.get("repo"),',
      '        title=p.get("title"),',
      '    ))',
      'if act == "bin":',
      '    out.update(bin_entry(key))',
      'elif act == "unbin":',
      '    out.update(unbin_entry(key))',
      'st = load_archive_state(load_config().state_dir).to_dict()',
      'print(json.dumps({"ok": True, **out, "items": st["items"], "binnedIds": st["binned_ids"]}, ensure_ascii=False))',
    ].join('\n');

    const hasMetaUpdate =
      rawVis !== undefined ||
      rawWs !== undefined ||
      clearRelated ||
      relatedNodeId !== undefined ||
      repo !== undefined ||
      title !== undefined;

    if (!hasMetaUpdate && !action) {
      return {
        status: 400,
        payload: { ok: false, error: 'Provide at least one of visibility, workStatus, action, relatedNodeId, repo, or title.' },
      };
    }

    const result = await runRatCorePython(
      script,
      {
        key,
        action,
        hasMetaUpdate,
        visibility: rawVis,
        workStatus: rawWs,
        relatedNodeId,
        clearRelated,
        repo,
        title,
      },
      6000
    );
    if (!result.ok) {
      return { status: 503, payload: { ok: false, error: result.reason } };
    }
    return { status: 200, payload: result.data as Record<string, unknown> };
  };

  app.post('/api/rat/archive/state', async (req, res) => {
    const out = await handleArchiveMutation(req.body);
    res.status(out.status).json(out.payload);
  });

  app.post('/api/rat/archive/bin', async (req, res) => {
    const out = await handleArchiveMutation(req.body, 'bin');
    res.status(out.status).json(out.payload);
  });

  app.post('/api/rat/archive/unbin', async (req, res) => {
    const out = await handleArchiveMutation(req.body, 'unbin');
    res.status(out.status).json(out.payload);
  });

  // Move a conversation (Antigravity, Claude Code, or RAT state) to the Trash. Requires confirm: true.
  app.post('/api/rat/archive/delete', async (req, res) => {
    const body = (req.body ?? {}) as { key?: unknown; confirm?: unknown };
    if (body.confirm !== true) {
      res.status(400).json({ ok: false, error: 'Deletion requires confirm: true.' });
      return;
    }
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    const sep = key.indexOf(':');
    if (sep <= 0) {
      res.status(400).json({ ok: false, error: 'Valid archive key (<source>:<id>) is required.' });
      return;
    }
    const source = key.slice(0, sep);
    const entryId = key.slice(sep + 1);
    if (source !== 'claude' && source !== 'antigravity' && source !== 'rat_state') {
      res.status(400).json({ ok: false, error: `Refusing to delete source "${source}".` });
      return;
    }
    const script = [
      'import json, sys',
      'from rat.archive import trash_entry',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'print(json.dumps(trash_entry(str(payload.get("source") or ""), str(payload.get("entryId") or ""))))',
    ].join('\n');
    const result = await runRatCorePython(script, { source, entryId }, 10000);
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });

  // Server-side metadata for Desk chat titles, pinned chats, pinned plates, and hidden plates.
  let metaWrites: Promise<void> = Promise.resolve();

  app.get('/api/rat/chat/meta', async (_req, res) => {
    const script = [
      'import json',
      'from rat.config import load_config',
      'p = load_config().state_dir / "desk_meta.json"',
      'if not p.is_file():',
      '    print(json.dumps({"titles": {}, "pinnedChats": [], "pinnedPlates": [], "hiddenPlates": []}))',
      'else:',
      '    try:',
      '        d = json.loads(p.read_text(encoding="utf-8"))',
      '    except Exception:',
      '        d = {}',
      '    print(json.dumps({',
      '        "titles": d.get("titles") if isinstance(d.get("titles"), dict) else {},',
      '        "pinnedChats": d.get("pinnedChats") if isinstance(d.get("pinnedChats"), list) else [],',
      '        "pinnedPlates": d.get("pinnedPlates") if isinstance(d.get("pinnedPlates"), list) else [],',
      '        "hiddenPlates": d.get("hiddenPlates") if isinstance(d.get("hiddenPlates"), list) else [],',
      '    }))',
    ].join('\n');
    const result = await runRatCorePython(script, {}, 6000);
    if (!result.ok) {
      res.json({ titles: {}, pinnedChats: [], pinnedPlates: [], hiddenPlates: [] });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/rat/chat/meta', async (req, res) => {
    const body = (req.body ?? {}) as {
      titles?: Record<string, string>;
      pinnedChats?: string[];
      pinnedPlates?: string[];
      hiddenPlates?: string[];
    };
    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.store import atomic_write_json',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'p = load_config().state_dir / "desk_meta.json"',
      'cur = {}',
      'if p.is_file():',
      '    try:',
      '        cur = json.loads(p.read_text(encoding="utf-8")) or {}',
      '    except Exception:',
      '        cur = {}',
      'for k in ("titles", "pinnedChats", "pinnedPlates", "hiddenPlates"):',
      '    if k in payload and payload[k] is not None:',
      '        cur[k] = payload[k]',
      'atomic_write_json(p, cur)',
      'print(json.dumps({"ok": True, **cur}))',
    ].join('\n');
    // One write at a time: each is a read-modify-write of desk_meta.json in its own process, and two at once lost one
    const write = metaWrites.then(() => runRatCorePython(script, body, 6000));
    metaWrites = write.then(() => undefined, () => undefined);
    const result = await write;
    if (!result.ok) {
      res.status(503).json({ ok: false, error: result.reason });
      return;
    }
    res.json(result.data);
  });

  // Load real terminal chat turns + latest diff for a node inside Work Graph (0 tokens).
  app.get('/api/rat/chat', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.slice(0, 1024) : '';
    const chatId = typeof req.query.chatId === 'string' ? req.query.chatId.slice(0, 128) : '';
    if (!chatId) {
      res.status(400).json({ available: false, reason: 'chatId is required.', messages: [] });
      return;
    }
    const script = [
      'import json, re, sys',
      'from pathlib import Path',
      'from rat.ask import hide_ask',
      'from rat.board import extra_session_dirs_for_repo, find_project, load_turns_in_session_dir, repo_member_dirs',
      'from rat.config import load_config',
      'from rat.desk_chat import made_files, only_asks_for_more, own_note, tokens_used',
      'from rat.health import evaluate_chat_health',
      'from rat.session import SessionManager',
      'from rat.store import WorkspaceStore',
      'from rat.worktree import read_diff',
      'inp = json.loads(sys.stdin.read() or "{}")',
      'wanted = str(inp.get("project") or "")',
      'cid = str(inp.get("chatId") or "")',
      'if cid.startswith(("claude:", "antigravity:")):  # held in another app: its own transcript is the chat',
      '    from rat.chat_index import messages',
      '    print(json.dumps({"available": True, "messages": messages(cid), "latestDiff": ""}, ensure_ascii=False))',
      '    raise SystemExit(0)',
      'cfg = load_config()',
      'store = WorkspaceStore(cfg)',
      'state = store.load_state()',
      'found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=store)',
      'if found is None:',
      '    print(json.dumps({"available": False, "reason": "Project not found.", "messages": []}))',
      '    raise SystemExit(0)',
      'main_root, members = repo_member_dirs(found, state)',
      'turns, home = [], main_root',
      'if cid.startswith("default@"):  # one of several folders that each had a chat called "default"',
      '    cid, _, slug = cid.partition("@")',
      '    turns = load_turns_in_session_dir(store.cfg.sessions_dir / Path(slug).name, cid, limit=40)',
      '    members = []',
      '# Every folder of a repo can hold a chat called "default": the graph shows the one used last, so read that one',
      'held = [(store._chat_file(m, cid), m) for m in members if m.is_dir()]',
      'for _, mdir in sorted(((f.stat().st_mtime_ns, m) for f, m in held if f.is_file()), reverse=True):',
      '    ts = store.load_turns(mdir, chat_id=cid, limit=40)',
      '    if ts:',
      '        turns, home = ts, mdir',
      '        break',
      'if not turns:',
      '    for sdir in extra_session_dirs_for_repo(store, main_root, members):',
      '        ts = load_turns_in_session_dir(sdir, cid, limit=40)',
      '        if ts:',
      '            turns = ts',
      '            break',
      'raw_base = cfg.raw_dir.resolve()',
      'def _resolve_turn_diff(t):',
      '    d = t.diff or ""',
      '    if "[diff cut: whole diff in " in d:',
      '        idx = d.rfind("[diff cut: whole diff in ")',
      '        pstr = d[idx + len("[diff cut: whole diff in "):].rstrip("]\\r\\n ")',
      '        pp = Path(pstr).resolve() if pstr else None',
      '        if pp and str(pp).startswith(str(raw_base) + "/") and pp.is_file():',
      '            try:',
      '                return pp.read_text(encoding="utf-8", errors="ignore")',
      '            except OSError:',
      '                pass',
      '    return d',
      'msgs = []',
      'resolved_diffs = []',
      'for idx, t in enumerate(turns):',
      '    note = own_note(t.prompt)',
      '    if note:  # RAT wrote this one, not the user',
      '        msgs.append({"id": f"{cid}-u-{idx}", "role": "user", "by": "rat", "content": note[0], "detail": note[1], "timestamp": t.timestamp})',
      '    elif t.prompt:',
      '        msgs.append({"id": f"{cid}-u-{idx}", "role": "user", "content": t.prompt[:12000], "timestamp": t.timestamp})',
      '    resp_body, _ = hide_ask(t.response or "")',
      '    if only_asks_for_more(t):  # the next run is the stronger model; without one the reason is the answer',
      '        resp_body = "" if idx + 1 < len(turns) else "This needs a stronger model: " + resp_body.strip().removeprefix("ESCALATE:").strip()',
      '    if t.refused:',
      '        back = re.search(r"resets [^·]+", resp_body)',
      '        resp_body = "Not delivered: the agent was out of turns" + (f", {back.group(0).strip()}" if back else "") + "."',
      '    tdiff = _resolve_turn_diff(t)',
      '    if tdiff.strip():',
      '        resolved_diffs.append(tdiff)',
      '    if resp_body or tdiff:',
      '        msgs.append({',
      '            "id": f"{cid}-a-{idx}",',
      '            "role": "assistant",',
      '            "content": resp_body[:16000],',
      '            "agent": t.agent or "claude",',
      '            "model": t.model or "",',
      '            "diff": tdiff[:40000],',
      '            "tokens": t.tokens,',
      '            "checkPassed": t.check_passed,',
      '            "verdict": t.verdict,',
      '            "timestamp": t.timestamp,',
      '        })',
      'latest_diff = resolved_diffs[-1] if resolved_diffs else ""',
      'own = SessionManager(store, state).get_config(home, cid)',
      'setup = {"agent": own.agent, "model": own.model, "mode": own.mode, "effort": own.effort}',
      'health = evaluate_chat_health(turns, cfg.chat_cap_for(turns[-1].agent)) if turns else None',
      'chat_health = {"level": health.level, "verdict": health.verdict(), "memoryPct": round(health.remaining_pct) if health.tokens_exact else None, "onTrackPct": health.on_track_pct} if health else None',
      'print(json.dumps({"available": True, "messages": msgs, "latestDiff": (latest_diff or "")[:40000], "health": chat_health, "setup": setup, "tokens": tokens_used(turns), "made": made_files(turns, home)}, ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { project, chatId }, 8000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, messages: [], latestDiff: '' });
      return;
    }
    res.json(result.data);
  });

  // Opt-in AI Assist for Work Graph (split, simplify, handoff). Only runs when the user clicks a button.
  // Prefers cheap local Ollama or configured Gemini key; falls back cleanly to 0-token local rules.
  app.post('/api/rat/assist', async (req, res) => {
    const body = (req.body ?? {}) as {
      mode?: unknown;
      title?: unknown;
      text?: unknown;
      nodes?: unknown;
      files?: unknown;
    };
    const mode = body.mode === 'split' || body.mode === 'simplify' || body.mode === 'handoff' ? body.mode : '';
    if (!mode) {
      res.status(400).json({ ok: false, error: 'mode must be split, simplify, or handoff.' });
      return;
    }

    const title = typeof body.title === 'string' ? body.title.slice(0, 200) : '';
    const text = typeof body.text === 'string' ? body.text.slice(0, 6000) : '';
    const files = Array.isArray(body.files)
      ? body.files.filter((f): f is string => typeof f === 'string').slice(0, 12)
      : [];
    const nodes = Array.isArray(body.nodes)
      ? body.nodes
          .slice(0, 24)
          .map((n) => {
            const o = (n ?? {}) as Record<string, unknown>;
            return {
              id: String(o.id || ''),
              title: String(o.title || '').slice(0, 160),
              summary: String(o.summary || '').slice(0, 400),
            };
          })
          .filter((n) => n.id)
      : [];

    const geminiKey = getGeminiApiKey();
    const askLlm = async (prompt: string): Promise<{ text: string; engine: string } | null> => {
      // 1. Try local Ollama first (0 cloud quota!)
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 8000);
        const r = await fetch('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'qwen2.5-coder:7b', prompt, stream: false, format: 'json' }),
          signal: ctl.signal,
        });
        clearTimeout(t);
        if (r.ok) {
          const data = (await r.json()) as { response?: string };
          if (data.response && data.response.trim()) return { text: data.response.trim(), engine: 'ollama' };
        }
      } catch {
        // Ollama not running or model missing — fall through
      }

      // 2. Try cheap Gemini flash when API key is configured
      if (geminiKey) {
        try {
          const { getAiClient } = await import('./gemini.ts');
          const ai = getAiClient();
          const resp = await ai.models.generateContent({
            model: MODEL,
            contents: prompt,
            config: { responseMimeType: 'application/json' },
          });
          const out = resp.text?.trim();
          if (out) return { text: out, engine: MODEL };
        } catch {
          // Fall back cleanly to deterministic local result
        }
      }
      return null;
    };

    try {
      if (mode === 'split') {
        const llm = await askLlm(
          `Break this software task into 2 to 4 concrete, independent child subtasks. Return ONLY JSON: {"subtasks":[{"title":"max 6 words","prompt":"clear actionable prompt"}]}.\nTask: ${title}\nDetails: ${text}\nFiles: ${files.join(', ')}`
        );
        if (llm) {
          const parsed = JSON.parse(llm.text) as { subtasks?: Array<{ title?: string; prompt?: string }> };
          const subtasks = (parsed.subtasks ?? [])
            .filter((s) => s && typeof s.title === 'string' && typeof s.prompt === 'string')
            .slice(0, 5)
            .map((s) => ({ title: s.title!.trim().slice(0, 54), prompt: s.prompt!.trim() }));
          if (subtasks.length >= 2) {
            res.json({ ok: true, engine: llm.engine, subtasks });
            return;
          }
        }
        // Deterministic 0-token fallback
        const lines = text
          .split(/\n+/)
          .map((l) => l.replace(/^[-*•\d.)]+\s*/, '').trim())
          .filter((l) => l.length >= 8);
        const fallback =
          lines.length >= 2
            ? lines.slice(0, 4).map((l) => ({ title: l.slice(0, 48), prompt: l }))
            : [
                { title: `Core: ${title}`.slice(0, 48), prompt: `Implement the core change for: ${title}. ${text}`.trim() },
                { title: `Tests: ${title}`.slice(0, 48), prompt: `Add targeted tests and verify: ${title}.` },
              ];
        res.json({ ok: true, engine: 'local', subtasks: fallback });
        return;
      }

      if (mode === 'simplify') {
        const llm = await askLlm(
          `Shorten each task title to 3-6 plain words and summary to 1 concise sentence. Return ONLY JSON: {"updates":[{"id":"...","title":"...","summary":"..."}]}.\nItems: ${JSON.stringify(nodes)}`
        );
        if (llm) {
          const parsed = JSON.parse(llm.text) as { updates?: Array<{ id?: string; title?: string; summary?: string }> };
          const updates = (parsed.updates ?? []).filter(
            (u) => u && typeof u.id === 'string' && (typeof u.title === 'string' || typeof u.summary === 'string')
          );
          if (updates.length > 0) {
            res.json({ ok: true, engine: llm.engine, updates });
            return;
          }
        }
        const updates = nodes.map((n) => ({
          id: n.id,
          title: n.title.replace(/^\[pasted[^\]]*\]\s*/i, '').split(/\s+/).slice(0, 6).join(' '),
          summary: n.summary.split(/(?<=[.!?])\s+/)[0]?.slice(0, 160) || n.summary.slice(0, 160),
        }));
        res.json({ ok: true, engine: 'local', updates });
        return;
      }

      // mode === 'handoff'
      const llm = await askLlm(
        `Write a crisp 3-line handoff note (Done / Left / Watch out) for the next fresh agent session. Return ONLY JSON: {"handoff":"..."}.\nTask: ${title}\nContext: ${text}\nFiles: ${files.join(', ')}`
      );
      if (llm) {
        const parsed = JSON.parse(llm.text) as { handoff?: string };
        if (parsed.handoff && parsed.handoff.trim()) {
          res.json({ ok: true, engine: llm.engine, handoff: parsed.handoff.trim() });
          return;
        }
      }
      const handoff = [
        `Done: ${title}`,
        `Context: ${text.split(/\n+/)[0]?.slice(0, 180) || 'Continuing from parent checkpoint.'}`,
        files.length ? `Watch files: ${files.slice(0, 5).join(', ')}` : 'Watch: verify with project check.',
      ].join('\n');
      res.json({ ok: true, engine: 'local', handoff });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Assist failed' });
    }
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

  // Real repo-scoped chat turn execution (SSE) via RatApplication -> WakeupEngine.
  app.post('/api/rat/turn', async (req, res) => {
    const body = (req.body ?? {}) as {
      project?: unknown;
      chatId?: unknown;
      title?: unknown;
      prompt?: unknown;
      agent?: unknown;
      mode?: unknown;
      model?: unknown;
      effort?: unknown;
      beside?: unknown;
      worktree?: unknown;
    };
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 1024) : '';
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim().slice(0, 128) : '';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    const rawAgent = typeof body.agent === 'string' ? body.agent.trim().toLowerCase() : '';
    const pinnedAgent =
      rawAgent && rawAgent !== 'auto' && ALLOWED_RAT_CORE_AGENTS.has(rawAgent) ? rawAgent : null;
    const rawMode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : '';
    const mode = ALLOWED_RAT_MODES.has(rawMode) ? rawMode : null;
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 80) : null;
    const rawEffort = typeof body.effort === 'string' ? body.effort.trim().toLowerCase() : '';
    const effort = ALLOWED_RAT_EFFORTS.has(rawEffort) ? rawEffort : null;
    const beside = Array.isArray(body.beside)
      ? body.beside.filter((c): c is string => typeof c === 'string').slice(0, 20)
      : [];

    if (!project) {
      res.status(400).json({ ok: false, error: 'project is required.' });
      return;
    }
    if (!prompt) {
      res.status(400).json({ ok: false, error: 'prompt is required.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeSse = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 15000);
    heartbeat.unref();

    const controller = new AbortController();
    res.on('close', () => {
      clearInterval(heartbeat);
      if (!res.writableEnded) controller.abort();
    });

    if (isStubModeEnabled()) {
      await streamStubTurn({ prompt, project, mode: mode ?? 'build', writeSse, signal: controller.signal });
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
      return;
    }

    // Which folder the chat works in, its own settings and the queue per folder are rat/desk_turn.py's
    const script = 'from rat.desk_turn import main; main()';

    const result = await runRatCorePythonStream(
      script,
      { project, chatId, title, prompt, agent: pinnedAgent, mode, model, effort, beside, worktree: body.worktree === true },
      (evt) => {
        const type = typeof evt.type === 'string' ? evt.type : 'progress';
        const data = evt.data && typeof evt.data === 'object' ? evt.data : evt;
        writeSse(type, data);
      },
      TURN_TIMEOUT_MS,
      controller.signal
    );
    clearInterval(heartbeat);
    if (controller.signal.aborted) {
      if (chatId) void stopChat(project, chatId); // what it had opened by then is not started either
      return;
    }
    if (!result.ok) {
      writeSse('error', { ok: false, error: result.reason });
    } else {
      writeSse('result', result.data);
    }
    if (!res.writableEnded) res.end();
  });

  /** Stops a chat wherever it runs, with the smaller chats it opened. */
  const stopChat = (project: string, chatId: string) =>
    runRatCorePython<{ ok: boolean; stopped?: number }>('from rat.desk_turn import main_stop; main_stop()', { project, chatId }, 15000);

  // For a chat this page does not listen to: its runner or a terminal runs it
  app.post('/api/rat/turn/stop', async (req, res) => {
    const { project, chatId } = (req.body ?? {}) as { project?: unknown; chatId?: unknown };
    if (typeof project !== 'string' || !project.trim() || typeof chatId !== 'string' || !chatId.trim()) {
      res.status(400).json({ ok: false, error: 'project and chatId are required.' });
      return;
    }
    const result = await stopChat(project.trim().slice(0, 1024), chatId.trim().slice(0, 128));
    if (!result.ok) res.status(503).json({ ok: false, error: result.reason });
    else if ((result.data as { ok?: unknown } | undefined)?.ok === false) res.status(404).json(result.data);
    else res.json(result.data);
  });

  // Zero-token per-repository Project Map (subsystems, git commits, RAT + Claude chats).
  app.get('/api/rat/project-map', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.trim().slice(0, 1024) : '';
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.board import find_project',
      'from rat.config import load_config',
      'from rat.project_map import build_project_map',
      'from rat.store import WorkspaceStore',
      'inp = json.loads(sys.stdin.read() or "{}")',
      'wanted = str(inp.get("project") or "")',
      'cfg = load_config()',
      'store = WorkspaceStore(cfg)',
      'state = store.load_state()',
      'found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=store)',
      'if found is None or not found.is_dir():',
      '    print(json.dumps({"available": False, "reason": f"Repository not found for {wanted!r}.", "subsystems": []}))',
      'else:',
      '    print(json.dumps(build_project_map(found, cfg=cfg, store=store, state=state), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { project }, 10000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, subsystems: [] });
      return;
    }
    res.json(result.data);
  });

  // Zero-token capability-level dependency graph (real AST import edges + diff-tied chats).
  app.get('/api/rat/capability-graph', async (req, res) => {
    const project = typeof req.query.project === 'string' ? req.query.project.trim().slice(0, 1024) : '';
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.board import find_project',
      'from rat.config import load_config',
      'from rat.project_map import build_capability_graph',
      'from rat.store import WorkspaceStore',
      'inp = json.loads(sys.stdin.read() or "{}")',
      'wanted = str(inp.get("project") or "")',
      'cfg = load_config()',
      'store = WorkspaceStore(cfg)',
      'state = store.load_state()',
      'found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=store)',
      'if found is None or not found.is_dir():',
      '    print(json.dumps({"available": False, "reason": f"Repository not found for {wanted!r}.", "nodes": [], "edges": []}))',
      'else:',
      '    print(json.dumps(build_capability_graph(found, cfg=cfg, store=store, state=state), ensure_ascii=False))',
    ].join('\n');
    const result = await runRatCorePython(script, { project }, 10000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, nodes: [], edges: [] });
      return;
    }
    res.json(result.data);
  });

  // Opt-in cached AI brief for one subsystem (only runs when clicked; prefers local Ollama, then Gemini flash).
  app.post('/api/rat/project-map/brief', async (req, res) => {
    const body = (req.body ?? {}) as {
      project?: unknown;
      subsystemId?: unknown;
      label?: unknown;
      head?: unknown;
      commits?: unknown;
      chats?: unknown;
      sampleFiles?: unknown;
    };
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 200) : '';
    const subsystemId = typeof body.subsystemId === 'string' ? body.subsystemId.trim().slice(0, 120) : '';
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 120) : subsystemId;
    const head = typeof body.head === 'string' ? body.head.trim().slice(0, 40) : '';
    const commits = Array.isArray(body.commits) ? body.commits.slice(0, 6) : [];
    const chats = Array.isArray(body.chats) ? body.chats.slice(0, 8) : [];
    const sampleFiles = Array.isArray(body.sampleFiles) ? body.sampleFiles.slice(0, 8) : [];

    if (!project || !subsystemId) {
      res.status(400).json({ ok: false, error: 'project and subsystemId are required.' });
      return;
    }

    const prompt = [
      `Summarize the current state of subsystem "${label}" (${subsystemId}/) in repo "${project}" in 3-4 ultra-concise bullet lines (Done / Active or Open / Next step). Plain text only, no fluff.`,
      `Files: ${sampleFiles.join(', ') || 'n/a'}`,
      `Recent commits: ${JSON.stringify(commits)}`,
      `Recent chats: ${JSON.stringify(chats)}`,
    ].join('\n');

    let briefText = '';
    let engine = 'local';

    // 1. Try local Ollama first (0 cloud quota)
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'qwen2.5-coder:7b', prompt, stream: false }),
        signal: ctl.signal,
      });
      clearTimeout(t);
      if (r.ok) {
        const data = (await r.json()) as { response?: string };
        if (data.response?.trim()) {
          briefText = data.response.trim().slice(0, 1000);
          engine = 'ollama';
        }
      }
    } catch {
      // Ollama unavailable — fall through
    }

    // 2. Try Gemini flash if configured
    if (!briefText && getGeminiApiKey()) {
      try {
        const { getAiClient } = await import('./gemini.ts');
        const resp = await getAiClient().models.generateContent({ model: MODEL, contents: prompt });
        if (resp.text?.trim()) {
          briefText = resp.text.trim().slice(0, 1000);
          engine = MODEL;
        }
      } catch {
        // Fall back deterministically
      }
    }

    // 3. Deterministic 0-token fallback
    if (!briefText) {
      const latestCommit =
        commits[0] && typeof commits[0] === 'object'
          ? String((commits[0] as { subject?: unknown }).subject || '')
          : '';
      briefText = [
        `Done: ${latestCommit || `Tracks ${sampleFiles.length} key files under ${subsystemId}/.`}`,
        `Chats: ${chats.length} linked thread(s) across RAT & Claude.`,
        `Next: Open the latest thread or run a check to continue ${label}.`,
      ].join('\n');
    }

    const saveScript = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.board import find_project',
      'from rat.config import load_config',
      'from rat.project_map import save_cached_brief',
      'from rat.store import WorkspaceStore',
      'p = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'store = WorkspaceStore(cfg)',
      'state = store.load_state()',
      'found = find_project(state, str(p["project"]), Path("."), allow_archived_slugs=True, store=store)',
      'if found is None or not found.is_dir():',
      '    print(json.dumps({"ok": False, "error": "Repository not found"}))',
      'else:',
      '    saved = save_cached_brief(cfg.state_dir, found, str(p["subsystemId"]), str(p["brief"]), str(p.get("head") or ""))',
      '    print(json.dumps({"ok": True, **saved}, ensure_ascii=False))',
    ].join('\n');

    const savedRes = await runRatCorePython(
      saveScript,
      { project, subsystemId, brief: briefText, head },
      6000
    );
    const saved = savedRes.ok ? (savedRes.data as { updatedAt?: string }) : {};
    res.json({
      ok: true,
      engine,
      subsystemId,
      text: briefText,
      updatedAt: saved.updatedAt || new Date().toISOString(),
    });
  });

  // Opt-in Tier B Smart Chat Grouping: clusters chat titles into 3-6 feature/topic groups & caches on disk.
  app.post('/api/rat/project-map/group', async (req, res) => {
    const body = (req.body ?? {}) as {
      project?: unknown;
      head?: unknown;
      chats?: unknown;
    };
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 200) : '';
    const head = typeof body.head === 'string' ? body.head.trim().slice(0, 40) : '';
    const chats = Array.isArray(body.chats)
      ? body.chats
          .slice(0, 40)
          .map((c) => {
            const o = (c ?? {}) as Record<string, unknown>;
            return {
              id: String(o.id || '').slice(0, 80),
              title: String(o.title || '').slice(0, 90),
              source: String(o.source || 'rat').slice(0, 16),
            };
          })
          .filter((c) => c.id && c.title)
      : [];

    if (!project || chats.length === 0) {
      res.status(400).json({ ok: false, error: 'project and non-empty chats are required.' });
      return;
    }

    const prompt = [
      `Group these software project chats from "${project}" into 3 to 6 crisp, meaningful feature/workstream clusters so the owner immediately knows what they are working on.`,
      'Return ONLY JSON: {"groups":[{"name":"2-4 words","summary":"1 short line","chatIds":["..."]}]}.',
      `Chats: ${JSON.stringify(chats.map((c) => ({ id: c.id, title: c.title })))}`,
    ].join('\n');

    let groups: Array<{ name: string; summary: string; chatIds: string[] }> = [];
    let engine = 'local';

    // 1. Prefer local Ollama (0 cloud quota)
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 9000);
      const r = await fetch('http://127.0.0.1:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'qwen2.5-coder:7b', prompt, stream: false, format: 'json' }),
        signal: ctl.signal,
      });
      clearTimeout(t);
      if (r.ok) {
        const data = (await r.json()) as { response?: string };
        const parsed = data.response ? (JSON.parse(data.response) as { groups?: unknown[] }) : null;
        if (parsed && Array.isArray(parsed.groups)) {
          groups = parsed.groups
            .map((g) => {
              const o = (g ?? {}) as Record<string, unknown>;
              return {
                name: String(o.name || '').trim().slice(0, 48),
                summary: String(o.summary || '').trim().slice(0, 140),
                chatIds: Array.isArray(o.chatIds) ? o.chatIds.map(String).slice(0, 20) : [],
              };
            })
            .filter((g) => g.name && g.chatIds.length > 0)
            .slice(0, 6);
          if (groups.length > 0) engine = 'ollama';
        }
      }
    } catch {
      // Fall through to Gemini flash
    }

    // 2. Gemini flash if configured
    if (groups.length === 0 && getGeminiApiKey()) {
      try {
        const { getAiClient } = await import('./gemini.ts');
        const resp = await getAiClient().models.generateContent({
          model: MODEL,
          contents: prompt,
          config: { responseMimeType: 'application/json' },
        });
        const parsed = resp.text ? (JSON.parse(resp.text) as { groups?: unknown[] }) : null;
        if (parsed && Array.isArray(parsed.groups)) {
          groups = parsed.groups
            .map((g) => {
              const o = (g ?? {}) as Record<string, unknown>;
              return {
                name: String(o.name || '').trim().slice(0, 48),
                summary: String(o.summary || '').trim().slice(0, 140),
                chatIds: Array.isArray(o.chatIds) ? o.chatIds.map(String).slice(0, 20) : [],
              };
            })
            .filter((g) => g.name && g.chatIds.length > 0)
            .slice(0, 6);
          if (groups.length > 0) engine = MODEL;
        }
      } catch {
        // Fall back deterministically
      }
    }

    // 3. Deterministic 0-token fallback bucket by dominant keyword
    if (groups.length === 0) {
      const buckets = new Map<string, string[]>();
      for (const c of chats) {
        const low = c.title.toLowerCase();
        const label =
          /ui|css|canvas|graph|board|map|layout|button|drawer/.test(low)
            ? 'UI & Work Graph'
            : /test|check|pytest|verify|lint|red|fail/.test(low)
              ? 'Tests & Verification'
              : /quota|vital|token|cost|cache|limit/.test(low)
                ? 'Quota & Token Diet'
                : /doc|readme|spec|plan|brief|handoff/.test(low)
                  ? 'Docs & Planning'
                  : 'Core & Runtime';
        buckets.set(label, [...(buckets.get(label) ?? []), c.id]);
      }
      groups = Array.from(buckets.entries()).map(([name, chatIds]) => ({
        name,
        summary: `${chatIds.length} chat(s) matched by topic keyword.`,
        chatIds,
      }));
    }

    const saveScript = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.board import find_project',
      'from rat.config import load_config',
      'from rat.project_map import save_cached_groups',
      'from rat.store import WorkspaceStore',
      'p = json.loads(sys.stdin.read() or "{}")',
      'cfg = load_config()',
      'store = WorkspaceStore(cfg)',
      'state = store.load_state()',
      'found = find_project(state, str(p["project"]), Path("."), allow_archived_slugs=True, store=store)',
      'if found is None or not found.is_dir():',
      '    print(json.dumps({"ok": False, "error": "Repository not found"}))',
      'else:',
      '    saved = save_cached_groups(cfg.state_dir, found, list(p["groups"]), str(p.get("head") or ""))',
      '    print(json.dumps({"ok": True, **saved}, ensure_ascii=False))',
    ].join('\n');

    const savedRes = await runRatCorePython(saveScript, { project, groups, head }, 6000);
    const saved = savedRes.ok ? (savedRes.data as { groupsUpdatedAt?: string }) : {};
    res.json({
      ok: true,
      engine,
      groups,
      groupsUpdatedAt: saved.groupsUpdatedAt || new Date().toISOString(),
    });
  });

  // 16. Unified RAT CLI state snapshot (skills, jobs, masked env status, ladder, budget, cost, check cmd)
  app.get('/api/rat/cli-state', async (_req, res) => {
    const SAFE_ENV_KEYS = [
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'OPENAI_API_KEY',
      'OPENROUTER_API_KEY',
      'OLLAMA_HOST',
      'RAT_ORDER',
      'RAT_LOCAL_MODEL',
    ] as const;

    const envKeys = SAFE_ENV_KEYS.map((key) => ({
      key,
      configured: Boolean(process.env[key] && String(process.env[key]).trim().length > 0),
    }));

    if (isStubModeEnabled()) {
      res.json({
        available: true,
        source: 'stub',
        leanMode: true,
        dietPaused: false,
        assistMode: true,
        budgetUsd: null,
        checkCommand: 'npm run lint',
        ladder: ['claude', 'agy-claude', 'agy-gemini', 'gemini', 'ollama'],
        skills: [],
        jobs: [],
        envKeys,
        costSummary: { totalCalls: 0, totalTokens: 0, estimatedUsd: 0 },
      });
      return;
    }

    const script = [
      'import json',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.engine import WakeupEngine',
      'cfg = load_config()',
      'eng = WakeupEngine(cfg)',
      'state = eng.store.load_state()',
      'workdir = Path(".").resolve()',
      'skills = []',
      'try:',
      '    from rat.skills import discover_skills',
      '    for s in discover_skills(workdir):',
      '        skills.append({"name": getattr(s, "name", str(s)), "description": getattr(s, "description", "")[:140]})',
      'except Exception:',
      '    skills = []',
      'jobs = []',
      'try:',
      '    from rat.jobs import list_jobs',
      '    for j in list_jobs(cfg.state_dir)[:15]:',
      '        jobs.append({"id": str(getattr(j, "id", "")), "status": str(getattr(j, "status", "unknown")), "title": str(getattr(j, "title", getattr(j, "prompt", "")))[:120], "agent": str(getattr(j, "agent", ""))})',
      'except Exception:',
      '    jobs = []',
      'records = []',
      'try:',
      '    records = eng.store.read_history(limit=100)',
      'except Exception:',
      '    records = []',
      'total_tokens = 0',
      'est_usd = 0.0',
      'for r in records:',
      '    if isinstance(r, dict):',
      '        total_tokens += int(r.get("tokens") or r.get("input_tokens") or 0) + int(r.get("output_tokens") or 0)',
      '        est_usd += float(r.get("cost_usd") or r.get("est_cost_usd") or 0.0)',
      'ladder = list(cfg.order) if getattr(cfg, "order", None) else ["claude", "agy-claude", "agy-gemini", "gemini", "ollama"]',
      'check_cmd = getattr(cfg, "check_command", None) or getattr(state, "check_command", None) or ""',
      'budget_usd = getattr(state, "budget_usd", None)',
      'print(json.dumps({',
      '    "available": True,',
      '    "source": "live",',
      '    "leanMode": bool(getattr(state, "lean_mode", True)),',
      '    "dietPaused": bool(getattr(state, "diet_paused", False)),',
      '    "assistMode": bool(getattr(state, "assist_mode", True)),',
      '    "budgetUsd": float(budget_usd) if isinstance(budget_usd, (int, float)) else None,',
      '    "checkCommand": str(check_cmd),',
      '    "ladder": [str(x) for x in ladder[:12]],',
      '    "skills": skills[:30],',
      '    "jobs": jobs[:20],',
      '    "costSummary": {"totalCalls": len(records), "totalTokens": int(total_tokens), "estimatedUsd": round(est_usd, 4)},',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, {}, 8000);
    if (!result.ok) {
      res.json({
        available: false,
        source: 'offline',
        reason: result.reason,
        leanMode: true,
        dietPaused: false,
        assistMode: true,
        budgetUsd: null,
        checkCommand: '',
        ladder: ['claude', 'agy-claude', 'agy-gemini', 'gemini', 'ollama'],
        skills: [],
        jobs: [],
        envKeys,
        costSummary: { totalCalls: 0, totalTokens: 0, estimatedUsd: 0 },
      });
      return;
    }

    res.json({
      ...(result.data as Record<string, unknown>),
      envKeys,
    });
  });

  // 17. Strictly allowlisted RAT CLI action dispatcher (0 shell execution, parameterized JSON stdin)
  const ALLOWED_CLI_ACTIONS = new Set([
    'lean',
    'diet',
    'assist',
    'budget',
    'rename',
    'doctor',
    'check',
    'router',
    'ladder',
    'quota',
    'cost',
    'skills',
    'jobs',
    'env',
  ]);

  app.post('/api/rat/cli-action', async (req, res) => {
    const body = (req.body ?? {}) as {
      action?: unknown;
      value?: unknown;
      title?: unknown;
      project?: unknown;
      chatId?: unknown;
    };

    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const project = typeof body.project === 'string' ? body.project.trim().slice(0, 1024) : '';
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim().slice(0, 128) : '';
    if (!ALLOWED_CLI_ACTIONS.has(action)) {
      res.status(400).json({ ok: false, error: `Unsupported CLI action: ${action || '(empty)'}` });
      return;
    }

    if (action === 'rename') {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title || title.length > 140) {
        res.status(400).json({ ok: false, error: 'Title must be 1–140 characters.' });
        return;
      }
      const refused = secretRefusal(title);
      if (refused) {
        res.status(400).json({ ok: false, error: refused });
        return;
      }
      // The chat to rename is named by the caller: "the active chat" of the server's own folder is not the user's chat.
      if (!project || !chatId) {
        res.status(400).json({ ok: false, error: 'Rename needs the project and chatId of the chat to rename.' });
        return;
      }
    }

    if (action === 'budget' && body.value !== null && body.value !== undefined && body.value !== '') {
      const num = Number(body.value);
      if (!Number.isFinite(num) || num < 0 || num > 10000) {
        res.status(400).json({ ok: false, error: 'Budget must be a number between 0 and 10000 USD.' });
        return;
      }
    }

    if (action === 'env') {
      const SAFE_ENV_KEYS = [
        'ANTHROPIC_API_KEY',
        'GEMINI_API_KEY',
        'OPENAI_API_KEY',
        'OPENROUTER_API_KEY',
        'OLLAMA_HOST',
        'RAT_ORDER',
        'RAT_LOCAL_MODEL',
      ] as const;
      const lines = SAFE_ENV_KEYS.map(
        (k) => `${k}: ${process.env[k] && String(process.env[k]).trim() ? 'configured' : 'unset'}`
      );
      res.json({ ok: true, action, summary: 'Provider keys (values masked)', output: lines.join('\n') });
      return;
    }

    if (isStubModeEnabled()) {
      res.json({
        ok: true,
        action,
        summary: `Applied /${action} in local desk mode`,
        output: `/${action} updated.`,
      });
      return;
    }

    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat.config import load_config',
      'from rat.engine import WakeupEngine',
      'p = json.loads(sys.stdin.read() or "{}")',
      'action = str(p.get("action") or "")',
      'val = p.get("value")',
      'cfg = load_config()',
      'eng = WakeupEngine(cfg)',
      'state = eng.store.load_state()',
      'workdir = Path(".").resolve()',
      'if action == "lean":',
      '    nxt = (not bool(getattr(state, "lean_mode", True))) if val is None else bool(val)',
      '    state.lean_mode = nxt',
      '    eng.store.save_state(state)',
      '    print(json.dumps({"ok": True, "action": action, "leanMode": nxt, "summary": f"Lean mode {\'ON\' if nxt else \'OFF\'}", "output": f"lean_mode = {nxt}"}))',
      'elif action == "diet":',
      '    cur_paused = bool(getattr(state, "diet_paused", False))',
      '    nxt_enabled = cur_paused if val is None else bool(val)',
      '    state.diet_paused = not nxt_enabled',
      '    eng.store.save_state(state)',
      '    print(json.dumps({"ok": True, "action": action, "dietPaused": not nxt_enabled, "summary": f"Token Diet {\'ON\' if nxt_enabled else \'PAUSED\'}", "output": f"diet_paused = {not nxt_enabled}"}))',
      'elif action == "assist":',
      '    nxt = (not bool(getattr(state, "assist_mode", True))) if val is None else bool(val)',
      '    state.assist_mode = nxt',
      '    eng.store.save_state(state)',
      '    print(json.dumps({"ok": True, "action": action, "assistMode": nxt, "summary": f"RAT Assist {\'ON\' if nxt else \'OFF\'}", "output": f"assist_mode = {nxt}"}))',
      'elif action == "budget":',
      '    if val is None or val == "":',
      '        cur = getattr(state, "budget_usd", None)',
      '        print(json.dumps({"ok": True, "action": action, "budgetUsd": cur, "summary": f"Budget cap: {cur if cur is not None else \'unlimited\'}", "output": f"budget_usd = {cur}"}))',
      '    else:',
      '        cap = float(val)',
      '        state.budget_usd = cap if cap > 0 else None',
      '        eng.store.save_state(state)',
      '        print(json.dumps({"ok": True, "action": action, "budgetUsd": state.budget_usd, "summary": f"Budget cap set to {state.budget_usd if state.budget_usd else \'unlimited\'}", "output": f"budget_usd = {state.budget_usd}"}))',
      'elif action == "rename":',
      '    from rat.board import find_project',
      '    title = str(p.get("title") or "").strip()[:140]',
      '    wanted, cid = str(p.get("project") or ""), str(p.get("chatId") or "")',
      '    found = find_project(state, wanted, Path("."), allow_archived_slugs=True, store=eng.store) if wanted and cid else None',
      '    if found is None or not found.is_dir() or not title or ":" in cid:',
      '        print(json.dumps({"ok": False, "action": action, "error": "No RAT chat to rename: give the project and chatId of one."}))',
      '    else:',
      '        eng.store.rename_chat(found, cid, title)',
      '        print(json.dumps({"ok": True, "action": action, "summary": f"Renamed chat to {title}", "output": title}))',
      'elif action in ("router", "ladder", "quota", "doctor", "cost", "skills", "jobs", "check"):',
      '    runtimes = eng.probe_runtimes()',
      '    lines = []',
      '    if action in ("router", "ladder"):',
      '        try:',
      '            dec = eng.choose_agent(runtimes=runtimes)',
      '            lines.append(f"Selected lane: {dec.agent} ({dec.reason})")',
      '        except Exception as exc:',
      '            lines.append(f"Route error: {exc}")',
      '        lines.append("Ladder: " + " -> ".join(str(x) for x in (getattr(cfg, "order", None) or [])))',
      '        for r in runtimes:',
      '            lines.append(f"  {r.name}: {\'ready\' if r.available and r.healthy else \'unavailable\'} ({r.note or \'ok\'})")',
      '    elif action == "quota":',
      '        for r in runtimes:',
      '            h5 = f"{r.h5_rem}%" if r.h5_rem is not None else "n/a"',
      '            d7 = f"{r.d7_rem}%" if r.d7_rem is not None else "n/a"',
      '            lines.append(f"{r.name}: 5h={h5} · 7d={d7} · source={r.quota_source or \'probe\'}")',
      '    elif action == "doctor":',
      '        cid = eng.store.get_active_chat(workdir, state)',
      '        turns = eng.store.load_turns(workdir, chat_id=cid)',
      '        try:',
      '            h = eng.assess_chat_health(turns)',
      '            lines.append(f"Health: {h.level} ({h.score}/100) · syndrome={h.syndrome}")',
      '            lines.append(f"Burn/turn: {h.burn_per_turn} tok · Est turns left: {h.est_turns_left}")',
      '            lines.append(f"Prescription: {h.prescription}")',
      '        except Exception as exc:',
      '            lines.append(f"Chat health unavailable: {exc}")',
      '    elif action == "cost":',
      '        recs = eng.store.read_history(limit=50)',
      '        tok = sum(int(r.get("tokens") or 0) for r in recs if isinstance(r, dict))',
      '        usd = sum(float(r.get("cost_usd") or 0.0) for r in recs if isinstance(r, dict))',
      '        lines.append(f"Recent calls: {len(recs)} · Tokens: {tok:,} · Est cost: ${usd:.4f}")',
      '    elif action == "skills":',
      '        try:',
      '            from rat.skills import discover_skills',
      '            sk = discover_skills(workdir)',
      '            lines = [f"{getattr(s, \'name\', s)}: {getattr(s, \'description\', \'\')[:90]}" for s in sk] or ["No workspace skills installed."]',
      '        except Exception:',
      '            lines = ["Skills module unavailable."]',
      '    elif action == "jobs":',
      '        try:',
      '            from rat.jobs import list_jobs',
      '            js = list_jobs(cfg.state_dir)[:15]',
      '            lines = [f"[{getattr(j, \'status\', \'?\')}] {getattr(j, \'id\', \'\')} — {getattr(j, \'title\', \'\')[:80]}" for j in js] or ["No background jobs running."]',
      '        except Exception:',
      '            lines = ["No background jobs found."]',
      '    elif action == "check":',
      '        cmd = getattr(cfg, "check_command", None) or getattr(state, "check_command", None) or "(none configured)"',
      '        lines.append(f"Configured check command: {cmd}")',
      '    print(json.dumps({"ok": True, "action": action, "summary": lines[0] if lines else f"/{action} complete", "output": "\\n".join(lines)}, ensure_ascii=False))',
      'else:',
      '    print(json.dumps({"ok": False, "error": "Unsupported action"}))',
    ].join('\n');

    const result = await runRatCorePython(
      script,
      { action, value: body.value ?? null, title: typeof body.title === 'string' ? body.title : '', project, chatId },
      8000
    );

    if (!result.ok) {
      res.json({
        ok: true,
        action,
        offline: true,
        summary: `/${action} applied locally (RAT backend offline: ${result.reason})`,
        output: `Local fallback active — ${result.reason}`,
      });
      return;
    }

    res.json(result.data);
  });
}
