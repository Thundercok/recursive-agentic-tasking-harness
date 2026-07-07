import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { Express } from 'express';
import {
  ALLOWED_RAT_COMMANDS,
  ALLOWED_RAT_CORE_AGENTS,
  ALLOWED_RAT_EFFORTS,
  ALLOWED_RAT_MODES,
  JSON_VIEW_COMMANDS,
  MODEL,
  ROOT_DIR,
  SAFE_MODEL_SLUG_RE,
  SAFE_TASK_ID_RE,
} from './env.ts';
import { formatApiError, getAiClient, getGeminiApiKey } from './gemini.ts';
import { recordPrepaidUsage } from './localStore.ts';

const execFileAsync = promisify(execFile);

export interface PythonRunnerConfig {
  bin: string;
  baseArgs: string[];
  label: string;
}

export function hasRatCorePackage(): boolean {
  return fs.existsSync(path.join(ROOT_DIR, 'rat_core', 'cli.py'));
}

export function detectPythonRunner(): PythonRunnerConfig | null {
  const customBin = process.env.RAT_PYTHON_BIN?.trim();
  const customEntry = process.env.RAT_CLI_ENTRY?.trim();
  const rootMain = path.join(ROOT_DIR, 'main.py');
  const legacyMain = path.join(ROOT_DIR, 'legacy_python', 'main.py');

  if (customBin) {
    if (customEntry) {
      const resolvedEntry = path.resolve(ROOT_DIR, customEntry);
      if (resolvedEntry.startsWith(ROOT_DIR + path.sep) && fs.existsSync(resolvedEntry)) {
        return { bin: customBin, baseArgs: [resolvedEntry], label: `${customBin} ${customEntry}` };
      }
    }
    return { bin: customBin, baseArgs: ['-m', 'rat.main'], label: `${customBin} -m rat.main` };
  }

  if (fs.existsSync(rootMain)) {
    return { bin: 'python3', baseArgs: [rootMain], label: 'python3 main.py' };
  }
  if (fs.existsSync(legacyMain)) {
    return { bin: 'python3', baseArgs: [legacyMain], label: 'python3 legacy_python/main.py' };
  }
  if (fs.existsSync(path.join(ROOT_DIR, 'rat', 'main.py'))) {
    return { bin: 'python3', baseArgs: ['-m', 'rat.main'], label: 'python3 -m rat.main' };
  }
  return null;
}

export function sanitizeArgv(
  rawArgv: unknown
): { ok: true; command: string; argv: string[] } | { ok: false; error: string } {
  if (!Array.isArray(rawArgv) || rawArgv.length === 0) {
    return { ok: false, error: 'Command argv must be a non-empty string array.' };
  }
  if (rawArgv.length > 24) {
    return { ok: false, error: 'Too many command arguments (max 24).' };
  }

  const argv: string[] = [];
  for (const item of rawArgv) {
    if (typeof item !== 'string') {
      return { ok: false, error: 'Every argument must be a string.' };
    }
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 512 || trimmed.includes('\0')) {
      return { ok: false, error: 'Invalid or empty argument.' };
    }
    argv.push(trimmed);
  }

  const command = argv[0];
  if (!ALLOWED_RAT_COMMANDS.has(command)) {
    return { ok: false, error: `Command "${command}" is not in the RAT CLI allowlist.` };
  }

  if (command === 'ask-file' && argv[1]) {
    const resolved = path.resolve(ROOT_DIR, argv[1]);
    if (!resolved.startsWith(ROOT_DIR + path.sep)) {
      return { ok: false, error: 'File path must remain inside the workspace root.' };
    }
  }

  return { ok: true, command, argv };
}

export function createRatCoreExecutors(pythonRunner: PythonRunnerConfig | null, hasRatCore: boolean) {
  async function runRatCorePython<T = Record<string, unknown>>(
    script: string,
    stdinPayload?: unknown,
    timeoutMs = 12000
  ): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
    if (!hasRatCore) {
      return { ok: false, reason: 'rat_core package not present' };
    }
    const pyBin = pythonRunner?.bin || process.env.RAT_PYTHON_BIN?.trim() || 'python3';
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      const MAX_BYTES = 2 * 1024 * 1024;
      const done = (val: { ok: true; data: T } | { ok: false; reason: string }) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };

      try {
        const child = spawn(pyBin, ['-c', script], {
          cwd: ROOT_DIR,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        const timer = setTimeout(() => {
          child.kill('SIGTERM');
          done({ ok: false, reason: 'rat_core timed out' });
        }, timeoutMs);

        child.stdout.on('data', (chunk: Buffer) => {
          if (stdout.length < MAX_BYTES) {
            stdout += chunk.toString('utf-8');
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          if (stderr.length < 32768) {
            stderr += chunk.toString('utf-8');
          }
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          done({ ok: false, reason: err.message });
        });
        child.on('close', () => {
          clearTimeout(timer);
          const trimmed = stdout.trim();
          const lastLine = trimmed.split(/\r?\n/).pop() || '';
          try {
            const parsed = JSON.parse(lastLine) as T;
            done({ ok: true, data: parsed });
          } catch {
            done({
              ok: false,
              reason: stderr.trim().split(/\r?\n/).pop() || 'rat_core returned invalid JSON',
            });
          }
        });

        child.stdin.write(JSON.stringify(stdinPayload ?? {}));
        child.stdin.end();
      } catch (err) {
        done({ ok: false, reason: err instanceof Error ? err.message : 'rat_core spawn error' });
      }
    });
  }

  function runRatCorePythonStream<T = Record<string, unknown>>(
    script: string,
    stdinPayload: unknown,
    onEvent: (event: Record<string, unknown>) => void,
    timeoutMs = 125000,
    signal?: AbortSignal
  ): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
    if (!hasRatCore) {
      return Promise.resolve({ ok: false, reason: 'rat_core package not present' });
    }
    const pyBin = pythonRunner?.bin || process.env.RAT_PYTHON_BIN?.trim() || 'python3';
    return new Promise((resolve) => {
      let stdoutBuf = '';
      let lastNonEventLine = '';
      let stderr = '';
      let settled = false;
      const EVENT_PREFIX = '__RAT_EVENT__';

      const done = (val: { ok: true; data: T } | { ok: false; reason: string }) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };

      try {
        const child = spawn(pyBin, ['-u', '-c', script], {
          cwd: ROOT_DIR,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          stdio: ['pipe', 'pipe', 'pipe'],
        });

        const handleAbort = () => {
          child.kill('SIGTERM');
          done({ ok: false, reason: 'Request cancelled by client' });
        };
        if (signal) {
          if (signal.aborted) {
            handleAbort();
            return;
          }
          signal.addEventListener('abort', handleAbort, { once: true });
        }

        const timer = setTimeout(() => {
          child.kill('SIGTERM');
          done({ ok: false, reason: 'rat_core timed out' });
        }, timeoutMs);

        const processLine = (line: string) => {
          const clean = line.trim();
          if (!clean) return;
          if (clean.startsWith(EVENT_PREFIX)) {
            try {
              const evt = JSON.parse(clean.slice(EVENT_PREFIX.length)) as Record<string, unknown>;
              onEvent(evt);
            } catch {
              // ignore malformed progress event
            }
          } else {
            lastNonEventLine = clean;
          }
        };

        child.stdout.on('data', (chunk: Buffer) => {
          stdoutBuf += chunk.toString('utf-8');
          const lines = stdoutBuf.split(/\r?\n/);
          stdoutBuf = lines.pop() ?? '';
          for (const ln of lines) {
            processLine(ln);
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          if (stderr.length < 32768) {
            stderr += chunk.toString('utf-8');
          }
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', handleAbort);
          done({ ok: false, reason: err.message });
        });
        child.on('close', () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', handleAbort);
          if (stdoutBuf.trim()) {
            processLine(stdoutBuf);
          }
          try {
            const parsed = JSON.parse(lastNonEventLine) as T;
            done({ ok: true, data: parsed });
          } catch {
            done({
              ok: false,
              reason: stderr.trim().split(/\r?\n/).pop() || 'rat_core returned invalid JSON',
            });
          }
        });

        child.stdin.write(JSON.stringify(stdinPayload ?? {}));
        child.stdin.end();
      } catch (err) {
        done({ ok: false, reason: err instanceof Error ? err.message : 'rat_core spawn error' });
      }
    });
  }

  return { runRatCorePython, runRatCorePythonStream };
}

function parseRatCoreRunBody(rawBody: unknown):
  | {
      ok: true;
      prompt: string;
      pinnedAgent: string | null;
      raceAgents: string[];
      model: string | null;
      effort: string;
      mode: string;
    }
  | { ok: false; error: string } {
  const body = (rawBody ?? {}) as {
    prompt?: unknown;
    agent?: unknown;
    raceAgents?: unknown;
    model?: unknown;
    effort?: unknown;
    mode?: unknown;
  };
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 4000) : '';
  if (!prompt) {
    return { ok: false, error: 'Prompt is required.' };
  }

  const rawRace = Array.isArray(body.raceAgents) ? body.raceAgents : [];
  const raceAgents: string[] = [];
  for (const item of rawRace) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!ALLOWED_RAT_CORE_AGENTS.has(clean)) {
      return { ok: false, error: `Invalid race agent "${item}".` };
    }
    if (!raceAgents.includes(clean)) raceAgents.push(clean);
  }

  let pinnedAgent: string | null = null;
  if (typeof body.agent === 'string' && body.agent.trim() && body.agent.trim() !== 'auto') {
    const clean = body.agent.trim().toLowerCase();
    if (!ALLOWED_RAT_CORE_AGENTS.has(clean)) {
      return { ok: false, error: `Invalid agent "${body.agent}".` };
    }
    pinnedAgent = clean;
  }

  const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
  const model = rawModel && SAFE_MODEL_SLUG_RE.test(rawModel) ? rawModel : null;

  const rawEffort = typeof body.effort === 'string' ? body.effort.trim().toLowerCase() : 'medium';
  const effort = ALLOWED_RAT_EFFORTS.has(rawEffort) ? rawEffort : 'medium';

  const rawMode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'build';
  const mode = ALLOWED_RAT_MODES.has(rawMode) ? rawMode : 'build';

  return { ok: true, prompt, pinnedAgent, raceAgents, model, effort, mode };
}

function buildRatCoreRunScript(emitEvents: boolean): string {
  return [
    'import json, sys, threading, time',
    'from concurrent.futures import ThreadPoolExecutor',
    'from pathlib import Path',
    'from rat_core.config import load_config',
    'from rat_core.engine import WakeupEngine, score_candidate',
    'from rat_core.worktree import TaskWorktree, cleanup_worktree',
    'payload = json.loads(sys.stdin.read() or "{}")',
    'prompt = str(payload.get("prompt") or "").strip()',
    'pinned = payload.get("agent")',
    'race = payload.get("raceAgents") or []',
    'model = payload.get("model") or None',
    'effort = str(payload.get("effort") or "medium")',
    'mode = str(payload.get("mode") or "build")',
    'workdir = Path(payload.get("workdir") or ".").resolve()',
    'eng = WakeupEngine(load_config())',
    '_ev_lock = threading.Lock()',
    `EMIT = ${emitEvents ? 'True' : 'False'}`,
    'def emit(evt):',
    '    if not EMIT:',
    '        return',
    '    with _ev_lock:',
    '        print("__RAT_EVENT__" + json.dumps(evt, ensure_ascii=False), flush=True)',
    'def ser(o, is_win=False):',
    '    return {',
    '        "task_id": o.task_id,',
    '        "agent": o.result.agent_name,',
    '        "version": o.result.agent_version,',
    '        "verdict": o.verdict.status,',
    '        "exit_code": o.result.exit_code,',
    '        "seconds": round(float(o.result.wall_seconds), 2),',
    '        "tokens": o.result.tokens,',
    '        "response": (o.response_text or "")[:12000],',
    '        "diff": (o.result.diff or "")[:16000],',
    '        "unsupported_claims": list(o.verdict.unsupported_claims),',
    '        "is_winner": is_win,',
    '    }',
    'try:',
    '    if len(race) >= 2:',
    '        total_lanes = len(race)',
    '        completed = {"n": 0}',
    '        emit({"phase": "worktree", "detail": f"preparing {total_lanes} isolated worktrees", "completedLanes": 0, "totalLanes": total_lanes})',
    '        def _run_lane(ag):',
    '            t0 = time.monotonic()',
    '            emit({"phase": "running", "lane": ag, "laneStatus": "running", "detail": f"{ag}: executing in worktree", "completedLanes": completed["n"], "totalLanes": total_lanes})',
    '            def _on_tool(tool_name):',
    '                emit({"phase": "running", "lane": ag, "laneStatus": "running", "detail": f"{ag}: {tool_name}", "completedLanes": completed["n"], "totalLanes": total_lanes})',
    '            def _on_step(kind, text):',
    '                clean_txt = str(text or "").strip().splitlines()[0][:64] if text else kind',
    '                emit({"phase": "running", "lane": ag, "laneStatus": "running", "detail": f"{ag}: {clean_txt}", "completedLanes": completed["n"], "totalLanes": total_lanes})',
    '            def _on_progress(tok_s):',
    '                emit({"phase": "running", "lane": ag, "laneStatus": "running", "detail": f"{ag}: {tok_s}", "completedLanes": completed["n"], "totalLanes": total_lanes})',
    '            o = eng.execute_once(ag, prompt, workdir, model=model, use_worktree=True, on_progress=_on_progress, effort=effort, mode=mode, on_tool=_on_tool, on_step=_on_step)',
    '            with _ev_lock:',
    '                completed["n"] += 1',
    '                done_n = completed["n"]',
    '            st = "done" if o.result.exit_code == 0 else "error"',
    '            emit({"phase": "verifying" if done_n >= total_lanes else "running", "lane": ag, "laneStatus": st, "verdict": o.verdict.status, "seconds": round(time.monotonic() - t0, 2), "detail": f"{ag}: {o.verdict.status}", "completedLanes": done_n, "totalLanes": total_lanes})',
    '            return o',
    '        with ThreadPoolExecutor(max_workers=total_lanes) as pool:',
    '            futs = [pool.submit(_run_lane, ag) for ag in race]',
    '            outcomes = [f.result() for f in futs]',
    '        emit({"phase": "verifying", "detail": "scoring verified candidates", "completedLanes": total_lanes, "totalLanes": total_lanes})',
    '        winner = max(outcomes, key=score_candidate)',
    '        for o in outcomes:',
    '            if o is not winner and o.worktree_path is not None and o.worktree_branch is not None:',
    '                cleanup_worktree(TaskWorktree(workdir, o.worktree_path, o.worktree_branch))',
    '        cands = [ser(o, o.task_id == winner.task_id) for o in outcomes]',
    '        w = ser(winner, True)',
    '        report = {',
    '            "case_id": winner.task_id,',
    '            "status": "solved" if winner.result.exit_code == 0 else "failed",',
    '            "answer": w["response"] or "(no output)",',
    '            "claims": [],',
    '            "cost": {"tokens": int(winner.result.tokens or 0), "seconds": w["seconds"], "agents": [{"name": c["agent"], "version": c["version"] or "cli"} for c in cands]},',
    '            "verifier_verdict": {"status": winner.verdict.status, "unsupported_claims": w["unsupported_claims"]},',
    '        }',
    '        print(json.dumps({"ok": True, "available": True, "mode": "race", "winner": w, "candidates": cands, "case_report": report}, ensure_ascii=False), flush=True)',
    '    else:',
    '        dec = eng.choose_agent(prompt=prompt, preferred=pinned)',
    '        emit({"phase": "worktree", "lane": dec.agent, "laneStatus": "worktree", "detail": f"preparing worktree for {dec.agent}", "completedLanes": 0, "totalLanes": 1})',
    '        def _on_tool(tool_name):',
    '            emit({"phase": "running", "lane": dec.agent, "laneStatus": "running", "detail": f"{dec.agent}: {tool_name}", "completedLanes": 0, "totalLanes": 1})',
    '        def _on_step(kind, text):',
    '            clean_txt = str(text or "").strip().splitlines()[0][:64] if text else kind',
    '            emit({"phase": "running", "lane": dec.agent, "laneStatus": "running", "detail": f"{dec.agent}: {clean_txt}", "completedLanes": 0, "totalLanes": 1})',
    '        def _on_progress(tok_s):',
    '            emit({"phase": "running", "lane": dec.agent, "laneStatus": "running", "detail": f"{dec.agent}: {tok_s}", "completedLanes": 0, "totalLanes": 1})',
    '        emit({"phase": "running", "lane": dec.agent, "laneStatus": "running", "detail": f"running {dec.agent}", "completedLanes": 0, "totalLanes": 1})',
    '        outcome = eng.execute_once(dec.agent, prompt, workdir, model=model, use_worktree=True, triaged_local=dec.triaged_local, on_progress=_on_progress, effort=effort, mode=mode, on_tool=_on_tool, on_step=_on_step)',
    '        emit({"phase": "verifying", "lane": dec.agent, "laneStatus": "done" if outcome.result.exit_code == 0 else "error", "verdict": outcome.verdict.status, "detail": f"verified ({outcome.verdict.status})", "completedLanes": 1, "totalLanes": 1})',
    '        w = ser(outcome, True)',
    '        report = {',
    '            "case_id": outcome.task_id,',
    '            "status": "solved" if outcome.result.exit_code == 0 else "failed",',
    '            "answer": w["response"] or "(no output)",',
    '            "claims": [],',
    '            "cost": {"tokens": int(outcome.result.tokens or 0), "seconds": w["seconds"], "agents": [{"name": w["agent"], "version": w["version"] or "cli"}]},',
    '            "verifier_verdict": {"status": outcome.verdict.status, "unsupported_claims": w["unsupported_claims"]},',
    '        }',
    '        print(json.dumps({"ok": True, "available": True, "mode": "single", "winner": w, "candidates": [w], "case_report": report}, ensure_ascii=False), flush=True)',
    'except Exception as exc:',
    '    print(json.dumps({"ok": False, "available": True, "mode": "unavailable", "reason": str(exc)}, ensure_ascii=False), flush=True)',
  ].join('\n');
}

async function runServerGeminiSingleFallback(
  prompt: string,
  mode: string = 'build'
): Promise<Record<string, unknown>> {
  const startedMs = Date.now();
  const modeDirectives: Record<string, string> = {
    build: 'Mode: BUILD. Provide direct, concrete implementation code or patch steps.',
    plan: 'Mode: PLAN (read-only). Provide a crisp step-by-step engineering plan and verification checklist without fabricating edits.',
    architect: 'Mode: ARCHITECT (read-only). Focus on system boundaries, trade-offs, data flow, and clean component architecture.',
    ask: 'Mode: ASK (read-only Q&A). Answer clearly and concisely without proposing unsolicited file changes.',
  };
  const modeDirective = modeDirectives[mode] ?? modeDirectives.build;

  try {
    const ai = getAiClient();
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          `You are the Gemini agent inside RAT Desk. ${modeDirective} Reply in crisp English unless the user explicitly writes in another language. Use fenced code blocks when sharing code. Never fabricate git diffs or command outputs. No emojis.`,
      },
    });
    const text = (response.text ?? '').trim() || '(no output)';
    const seconds = Number(((Date.now() - startedMs) / 1000).toFixed(2));
    const totalTokens =
      (response.usageMetadata?.totalTokenCount as number | undefined) ??
      Math.max(1, Math.round((prompt.length + text.length) / 4));
    recordPrepaidUsage('agent', totalTokens, MODEL);
    const taskId = `gemini-api-${Date.now()}`;
    const candidate = {
      task_id: taskId,
      agent: 'gemini',
      version: MODEL,
      verdict: 'low',
      exit_code: 0,
      seconds,
      tokens: totalTokens,
      response: text.slice(0, 12000),
      diff: '',
      unsupported_claims: [],
      is_winner: true,
    };
    return {
      ok: true,
      available: true,
      mode: 'single',
      winner: candidate,
      candidates: [candidate],
      case_report: {
        case_id: taskId,
        status: 'solved',
        answer: candidate.response,
        claims: [],
        cost: {
          tokens: totalTokens,
          seconds,
          agents: [{ name: 'gemini', version: MODEL }],
        },
        verifier_verdict: {
          status: 'low',
          unsupported_claims: [],
        },
      },
    };
  } catch (err) {
    const formatted = formatApiError(err);
    return {
      ok: false,
      available: true,
      mode: 'unavailable',
      reason: formatted.message,
    };
  }
}

export function registerRatCoreRoutes(
  app: Express,
  pythonRunner: PythonRunnerConfig | null,
  executors: ReturnType<typeof createRatCoreExecutors>
): void {
  const { runRatCorePython, runRatCorePythonStream } = executors;

  // 1. Probe rat_core runtimes, quotas, 5-signal chat health & token diet savings
  app.get('/api/rat-core/status', async (_req, res) => {
    const script = [
      'import json',
      'from pathlib import Path',
      'from rat_core.config import load_config',
      'from rat_core.engine import WakeupEngine',
      'cfg = load_config()',
      'eng = WakeupEngine(cfg)',
      'runtimes = eng.probe_runtimes()',
      'route = None',
      'try:',
      '    dec = eng.choose_agent(runtimes=runtimes)',
      '    route = {"agent": dec.agent, "reason": dec.reason, "triaged_local": dec.triaged_local}',
      'except Exception:',
      '    route = None',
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
      'diet_savings = {',
      '    "lean_saved_tokens": int(ds.get("lean_saved_tokens") or 0),',
      '    "cache_read_tokens": int(ds.get("cache_read_tokens") or 0),',
      '    "slice_saved_tokens": int(ds.get("slice_saved_tokens") or 0),',
      '    "radar_saved_tokens": int(ds.get("radar_saved_tokens") or 0),',
      '    "local_intercept_saved_tokens": int(ds.get("local_intercept_saved_tokens") or 0),',
      '    "handoff_saved_tokens": int(ds.get("handoff_saved_tokens") or 0),',
      '}',
      'diet_savings["total_saved_tokens"] = sum(diet_savings.values())',
      'print(json.dumps({',
      '    "available": True,',
      '    "auto_triage": bool(cfg.auto_triage),',
      '    "local_model": cfg.local_model,',
      '    "credits": credits,',
      '    "lean_mode": bool(getattr(state, "lean_mode", True)),',
      '    "assist_mode": bool(getattr(state, "assist_mode", True)),',
      '    "route": route,',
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
      '    } for r in runtimes],',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, {}, 8000);
    const hasGeminiApi = Boolean(getGeminiApiKey());

    if (!result.ok) {
      if (hasGeminiApi) {
        res.json({
          available: true,
          auto_triage: false,
          local_model: MODEL,
          credits: null,
          lean_mode: true,
          assist_mode: true,
          chat_health: null,
          diet_savings: null,
          route: {
            agent: 'gemini',
            reason: `Server Gemini API (${MODEL})`,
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
            },
          ],
        });
        return;
      }
      res.json({ available: false, reason: result.reason, runtimes: [], route: null });
      return;
    }

    const data = result.data as {
      available?: boolean;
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
      }>;
      [key: string]: unknown;
    };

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

  // 1b. Live model catalog from rat_core.models
  app.get('/api/rat-core/models', async (req, res) => {
    const rawAgent = typeof req.query.agent === 'string' ? req.query.agent.trim().toLowerCase() : 'agy-claude';
    const agent = ALLOWED_RAT_CORE_AGENTS.has(rawAgent) ? rawAgent : 'agy-claude';

    const script = [
      'import json, sys',
      'from rat_core.config import load_config',
      'from rat_core.models import models_for_agent',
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
      'from rat_core.vitals import find_latest_sessions, inspect_claude_session, inspect_antigravity_session',
      'from rat_core.config import load_config',
      'from rat_core.store import WorkspaceStore',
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
      'from rat_core.config import load_config',
      'from rat_core.runlog import read_entries',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'limit = max(1, min(80, int(payload.get("limit") or 25)))',
      'cfg = load_config()',
      'entries = read_entries(cfg.runlog_file)',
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
      'from rat_core.config import load_config',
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
      'raw = json.loads(target.read_text(encoding="utf-8", errors="ignore"))',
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
    res.json(result.data);
  });

  // 5. Evolve diagnostics & local-Ollama proposal drafting (0 cloud quota)
  app.get('/api/rat-core/evolve', async (_req, res) => {
    const script = [
      'import json',
      'from rat_core.config import load_config',
      'from rat_core.evolve import analyze_runs',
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
      'from rat_core.config import load_config',
      'from rat_core.evolve import analyze_runs, draft_proposal_with_ollama',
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

  // 6. Execute single routed/pinned run OR multi-agent --race on isolated worktrees (JSON)
  app.post('/api/rat-core/run', async (req, res) => {
    const parsed = parseRatCoreRunBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ ok: false, available: true, mode: 'unavailable', reason: parsed.error });
      return;
    }

    const { prompt, pinnedAgent, raceAgents, model, effort, mode } = parsed;
    const script = buildRatCoreRunScript(false);

    const result = await runRatCorePython(
      script,
      { prompt, agent: pinnedAgent, raceAgents, model, effort, mode, workdir: ROOT_DIR },
      125000
    );

    const parsedData = result.ok
      ? (result.data as { ok?: boolean; reason?: string; [key: string]: unknown })
      : null;

    const shouldUseServerGemini =
      Boolean(getGeminiApiKey()) &&
      raceAgents.length < 2 &&
      (!result.ok || !parsedData?.ok) &&
      (pinnedAgent === null || pinnedAgent === 'gemini');

    if (shouldUseServerGemini) {
      res.json(await runServerGeminiSingleFallback(prompt, mode));
      return;
    }

    if (!result.ok) {
      res.json({ ok: false, available: false, mode: 'unavailable', reason: result.reason });
      return;
    }
    res.json(result.data);
  });

  // 6b. Live SSE streaming execution with real rat_core runtime feedback events
  app.post('/api/rat-core/run/stream', async (req, res) => {
    const parsed = parseRatCoreRunBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ ok: false, available: true, mode: 'unavailable', reason: parsed.error });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeSse = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    const { prompt, pinnedAgent, raceAgents, model, effort, mode } = parsed;
    const script = buildRatCoreRunScript(true);

    const result = await runRatCorePythonStream(
      script,
      { prompt, agent: pinnedAgent, raceAgents, model, effort, mode, workdir: ROOT_DIR },
      (evt) => {
        writeSse('progress', evt);
      },
      125000,
      controller.signal
    );

    const parsedData = result.ok
      ? (result.data as { ok?: boolean; reason?: string; [key: string]: unknown })
      : null;

    const shouldUseServerGemini =
      !controller.signal.aborted &&
      Boolean(getGeminiApiKey()) &&
      raceAgents.length < 2 &&
      (!result.ok || !parsedData?.ok) &&
      (pinnedAgent === null || pinnedAgent === 'gemini');

    if (shouldUseServerGemini) {
      writeSse('progress', {
        phase: 'running',
        lane: 'gemini',
        laneStatus: 'running',
        detail: `gemini: ${MODEL}`,
        completedLanes: 0,
        totalLanes: 1,
      });
      const fallback = await runServerGeminiSingleFallback(prompt, mode);
      writeSse('progress', {
        phase: 'verifying',
        lane: 'gemini',
        laneStatus: fallback.ok ? 'done' : 'error',
        detail: fallback.ok ? 'gemini: complete' : 'gemini: unavailable',
        completedLanes: 1,
        totalLanes: 1,
      });
      writeSse('result', fallback);
      res.end();
      return;
    }

    if (!result.ok) {
      writeSse('result', {
        ok: false,
        available: false,
        mode: 'unavailable',
        reason: result.reason,
      });
      res.end();
      return;
    }

    writeSse('result', result.data);
    res.end();
  });

  // 7. Zero-quota structured session handoff
  app.post('/api/rat-core/handoff', async (_req, res) => {
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat_core.config import load_config',
      'from rat_core.engine import WakeupEngine',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'workdir = Path(payload.get("workdir") or ".").resolve()',
      'eng = WakeupEngine(load_config())',
      'state = eng.store.load_state()',
      'cid = eng.store.get_active_chat(workdir, state)',
      'out = eng.run_handoff(workdir, cid, state, use_ollama=True)',
      'saved = max(0, int(out.tokens_before) - int(out.tokens_after))',
      'if saved > 0:',
      '    eng.store.record_diet_savings(state, "handoff_saved_tokens", saved)',
      'print(json.dumps({',
      '    "ok": True,',
      '    "available": True,',
      '    "new_chat_id": out.new_chat_id,',
      '    "summary": out.summary,',
      '    "tokens_before": out.tokens_before,',
      '    "tokens_after": out.tokens_after,',
      '    "used_ollama": out.used_ollama,',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, { workdir: ROOT_DIR }, 30000);
    if (!result.ok) {
      res.json({
        ok: false,
        available: false,
        summary: '',
        tokens_before: 0,
        tokens_after: 0,
        used_ollama: false,
        reason: result.reason,
      });
      return;
    }
    res.json(result.data);
  });

  // 7b. Zero-quota in-place /trim
  app.post('/api/rat-core/trim', async (_req, res) => {
    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat_core.config import load_config',
      'from rat_core.engine import WakeupEngine',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'workdir = Path(payload.get("workdir") or ".").resolve()',
      'eng = WakeupEngine(load_config())',
      'state = eng.store.load_state()',
      'cid = eng.store.get_active_chat(workdir, state)',
      'before_t, after_t = eng.trim_chat(workdir, cid, state)',
      'print(json.dumps({',
      '    "ok": True,',
      '    "available": True,',
      '    "chat_id": cid,',
      '    "tokens_before": int(before_t),',
      '    "tokens_after": int(after_t),',
      '    "saved": max(0, int(before_t) - int(after_t)),',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython(script, { workdir: ROOT_DIR }, 15000);
    if (!result.ok) {
      res.json({
        ok: false,
        available: false,
        tokens_before: 0,
        tokens_after: 0,
        saved: 0,
        reason: result.reason,
      });
      return;
    }
    res.json(result.data);
  });

  // 8. Safe non-destructive reverse-patch check & apply
  app.post('/api/rat-core/undo', async (req, res) => {
    const body = (req.body ?? {}) as { patch?: unknown; apply?: unknown };
    const patch = typeof body.patch === 'string' ? body.patch : '';
    const apply = body.apply === true;

    if (!patch.trim()) {
      res.status(400).json({ ok: false, applied: false, message: 'No diff patch provided to undo.' });
      return;
    }
    if (patch.length > 512 * 1024) {
      res.status(413).json({ ok: false, applied: false, message: 'Patch exceeds 512KB safety limit.' });
      return;
    }

    const script = [
      'import json, sys',
      'from pathlib import Path',
      'from rat_core.worktree import undo_patch',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'workdir = Path(payload.get("workdir") or ".").resolve()',
      'patch = str(payload.get("patch") or "")',
      'apply_flag = bool(payload.get("apply", False))',
      'ok, msg = undo_patch(workdir, patch, apply=apply_flag)',
      'print(json.dumps({',
      '    "ok": bool(ok),',
      '    "applied": bool(ok and apply_flag),',
      '    "message": msg or ("Reverted cleanly." if (ok and apply_flag) else ("Clean reverse-apply verified." if ok else "Patch no longer applies cleanly.")),',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython<{ ok: boolean; applied: boolean; message: string }>(
      script,
      { workdir: ROOT_DIR, patch, apply },
      15000
    );
    if (!result.ok) {
      res.json({ ok: false, applied: false, message: result.reason });
      return;
    }
    res.json(result.data);
  });

  // 9. RAT Local Python CLI Bridge (rat.cli/1 envelope + exit code 0/1/2/3 preservation)
  app.post('/api/rat/exec', async (req, res) => {
    const startedAt = Date.now();
    const parsed = sanitizeArgv((req.body as { argv?: unknown })?.argv);
    if (!parsed.ok) {
      res.status(400).json({
        schema: 'rat.cli/1',
        command: null,
        argv: [],
        ok: false,
        exit_code: 2,
        data: { error: parsed.error },
        view: {
          schema_version: 1,
          artifact_id: 'cli:error',
          revision: 1,
          title: 'Invalid command',
          blocks: [{ type: 'summary', data: { title: 'Invalid command', text: parsed.error, badge: 'exit 2' } }],
        },
        latency_ms: Date.now() - startedAt,
        transport: 'python-cli',
      });
      return;
    }

    if (!pythonRunner) {
      res.json({
        bridgeAvailable: false,
        reason: 'Python RAT runner not detected in host environment.',
        command: parsed.command,
        argv: parsed.argv,
      });
      return;
    }

    const cliArgs = [...pythonRunner.baseArgs, ...parsed.argv];
    if (JSON_VIEW_COMMANDS.has(parsed.command) && !cliArgs.includes('--json')) {
      cliArgs.push('--json');
    }

    try {
      const { stdout } = await execFileAsync(pythonRunner.bin, cliArgs, {
        cwd: ROOT_DIR,
        timeout: 12000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });

      const latencyMs = Date.now() - startedAt;
      const trimmed = stdout.trim();
      if (trimmed.startsWith('{')) {
        try {
          const envelope = JSON.parse(trimmed);
          if (envelope && envelope.schema === 'rat.cli/1') {
            res.json({
              bridgeAvailable: true,
              envelope: {
                ...envelope,
                latency_ms: latencyMs,
                transport: 'python-cli',
              },
            });
            return;
          }
        } catch {
          // Fall through to structured stdout wrap
        }
      }

      res.json({
        bridgeAvailable: true,
        envelope: {
          schema: 'rat.cli/1',
          command: parsed.command,
          argv: parsed.argv,
          ok: true,
          exit_code: 0,
          data: { stdout: trimmed },
          view: {
            schema_version: 1,
            artifact_id: `cli:${parsed.command}`,
            revision: 1,
            title: `rat ${parsed.argv.join(' ')}`,
            blocks: [
              {
                type: 'details',
                data: {
                  title: 'CLI Output',
                  content: trimmed || '(empty stdout)',
                },
              },
            ],
          },
          latency_ms: latencyMs,
          transport: 'python-cli',
        },
      });
    } catch (err: unknown) {
      const latencyMs = Date.now() - startedAt;
      const execErr = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      const rawStdout = typeof execErr.stdout === 'string' ? execErr.stdout.trim() : '';

      if (rawStdout.startsWith('{')) {
        try {
          const envelope = JSON.parse(rawStdout);
          if (envelope && envelope.schema === 'rat.cli/1') {
            const numericCode = [0, 1, 2, 3].includes(Number(envelope.exit_code))
              ? Number(envelope.exit_code)
              : 1;
            res.json({
              bridgeAvailable: true,
              envelope: {
                ...envelope,
                exit_code: numericCode,
                latency_ms: latencyMs,
                transport: 'python-cli',
              },
            });
            return;
          }
        } catch {
          // Not valid JSON
        }
      }

      const stderrText = typeof execErr.stderr === 'string' ? execErr.stderr : '';
      const missingDeps =
        execErr.code === 'ENOENT' ||
        stderrText.includes('ModuleNotFoundError') ||
        stderrText.includes('No module named');

      if (missingDeps) {
        res.json({
          bridgeAvailable: false,
          reason: 'Python environment or RAT runtime dependencies are not installed in this container.',
          command: parsed.command,
          argv: parsed.argv,
          latency_ms: latencyMs,
        });
        return;
      }

      const numericExit =
        typeof execErr.code === 'number' && [0, 1, 2, 3].includes(execErr.code) ? execErr.code : 1;
      res.json({
        bridgeAvailable: true,
        envelope: {
          schema: 'rat.cli/1',
          command: parsed.command,
          argv: parsed.argv,
          ok: false,
          exit_code: numericExit,
          data: { error: stderrText.trim() || execErr.message || 'RAT CLI execution failed.' },
          view: {
            schema_version: 1,
            artifact_id: `cli:${parsed.command}`,
            revision: 1,
            title: numericExit === 3 ? 'Command refused' : 'Command failed',
            blocks: [
              {
                type: 'summary',
                data: {
                  title: numericExit === 3 ? 'Refused by guard' : 'Execution error',
                  text: stderrText.trim() || execErr.message || 'RAT CLI execution failed.',
                  badge: `exit ${numericExit}`,
                },
              },
            ],
          },
          latency_ms: latencyMs,
          transport: 'python-cli',
        },
      });
    }
  });
}
