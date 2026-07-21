import type { Express } from 'express';
import { ALLOWED_RAT_CORE_AGENTS, MODEL, SAFE_TASK_ID_RE } from './env.ts';
import { getGeminiApiKey } from './gemini.ts';
import { loadWebDietDisk } from './dietStore.ts';
import { mergeDietLedgers, type TokenDietLedger } from '../src/engine/tokenDiet.ts';
import { buildStubCoreStatus, isStubModeEnabled } from './stubMode.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';

export function registerRatCoreDiagnosticsRoutes(
  app: Express,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython } = executors;

  // 1. Probe rat runtimes, quotas, 5-signal chat health & token diet savings
  app.get('/api/rat-core/status', async (_req, res) => {
    if (isStubModeEnabled()) {
      res.json(buildStubCoreStatus(loadWebDietDisk()));
      return;
    }

    const script = [
      'import json',
      'from pathlib import Path',
      'from rat.config import load_config',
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
    const webDiet = loadWebDietDisk();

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
          diet_savings: webDiet,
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
        diet_savings: webDiet,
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

    const mergedDiet = mergeDietLedgers(webDiet, data.diet_savings);
    mergedDiet.diet_paused = Boolean(webDiet.diet_paused || data.diet_savings?.diet_paused);
    data.diet_savings = mergedDiet;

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

  // 2. Inspect Claude Code & Antigravity session vitals
  app.get('/api/rat-core/vitals', async (_req, res) => {
    const script = [
      'import json',
      'from rat.vitals import find_latest_sessions, inspect_claude_session, inspect_antigravity_session',
      'from rat.config import load_config',
      'from rat.store import WorkspaceStore',
      'latest = find_latest_sessions()',
      'sessions = []',
      'if latest.get("claude") is not None:',
      '    cv = inspect_claude_session(latest["claude"])',
      '    sessions.append({"source": cv.source, "context_tokens": cv.context_tokens, "context_limit": cv.context_limit, "context_pct": cv.context_pct, "remaining_pct": cv.remaining_pct, "compactions": cv.compactions, "corrections": cv.corrections, "level": cv.level})',
      'if latest.get("antigravity") is not None:',
      '    av = inspect_antigravity_session(latest["antigravity"])',
      '    sessions.append({"source": av.source, "context_tokens": av.context_tokens, "context_limit": av.context_limit, "context_pct": av.context_pct, "remaining_pct": av.remaining_pct, "compactions": av.compactions, "corrections": av.corrections, "level": av.level})',
      'store = WorkspaceStore(load_config())',
      'h5, d7 = store.read_claude_limits()',
      'print(json.dumps({"available": True, "sessions": sessions, "claude_limits": {"h5_rem": h5, "d7_rem": d7}}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, {}, 8000);
    if (!result.ok) {
      res.json({ available: false, reason: result.reason, sessions: [], claude_limits: null });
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
      '    "diff": str(raw.get("diff") or "")[:20000],',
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

  // 5. Evolve diagnostics & local-Ollama proposal drafting (0 cloud quota)
  app.get('/api/rat-core/evolve', async (_req, res) => {
    const script = [
      'import json',
      'from rat.config import load_config',
      'from rat.evolve import analyze_runs',
      'rep = analyze_runs(load_config())',
      'print(json.dumps({',
      '    "available": True,',
      '    "total_runs": rep.total_runs,',
      '    "by_agent": rep.by_agent,',
      '    "corrected_count": len(rep.corrected_examples),',
      '    "wasted_cloud_count": len(rep.wasted_cloud_turns),',
      '    "recommendations": rep.recommendations,',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, {}, 8000);
    if (!result.ok) {
      res.json({
        available: false,
        reason: result.reason,
        total_runs: 0,
        by_agent: {},
        corrected_count: 0,
        wasted_cloud_count: 0,
        recommendations: [],
      });
      return;
    }
    res.json(result.data);
  });

  app.post('/api/rat-core/evolve/propose', async (_req, res) => {
    const script = [
      'import json',
      'from rat.config import load_config',
      'from rat.evolve import analyze_runs, draft_proposal_with_ollama',
      'cfg = load_config()',
      'rep = analyze_runs(cfg)',
      'out = draft_proposal_with_ollama(rep, cfg)',
      'if out is None:',
      '    print(json.dumps({"ok": False, "available": True, "reason": "Ollama is not available on PATH or returned no proposal."}))',
      'else:',
      '    text = out.read_text(encoding="utf-8", errors="ignore")[:12000]',
      '    print(json.dumps({"ok": True, "available": True, "proposal_path": out.name, "content": text}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, {}, 50000);
    if (!result.ok) {
      res.json({ ok: false, available: false, reason: result.reason });
      return;
    }
    res.json(result.data);
  });
}
