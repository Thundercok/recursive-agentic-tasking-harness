import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  ALLOWED_AGENT_P_COMMANDS,
  ALLOWED_AGENT_P_CORE_AGENTS,
  ALLOWED_AGENT_P_EFFORTS,
  ALLOWED_AGENT_P_MODES,
  ROOT_DIR,
  SAFE_MODEL_SLUG_RE,
} from './env.ts';

export interface PythonRunnerConfig {
  bin: string;
  baseArgs: string[];
  label: string;
}

export function hasAgentPCorePackage(): boolean {
  return fs.existsSync(path.join(ROOT_DIR, 'agent_p_core', 'cli.py'));
}

export function detectPythonRunner(): PythonRunnerConfig | null {
  const customBin = process.env.AGENT_P_PYTHON_BIN?.trim();
  const customEntry = process.env.AGENT_P_CLI_ENTRY?.trim();
  const rootMain = path.join(ROOT_DIR, 'main.py');
  const legacyMain = path.join(ROOT_DIR, 'legacy_python', 'main.py');

  if (customBin) {
    if (customEntry) {
      const resolvedEntry = path.resolve(ROOT_DIR, customEntry);
      if (resolvedEntry.startsWith(ROOT_DIR + path.sep) && fs.existsSync(resolvedEntry)) {
        return { bin: customBin, baseArgs: [resolvedEntry], label: `${customBin} ${customEntry}` };
      }
    }
    return { bin: customBin, baseArgs: ['-m', 'agent_p.main'], label: `${customBin} -m agent_p.main` };
  }

  if (fs.existsSync(rootMain)) {
    return { bin: 'python3', baseArgs: [rootMain], label: 'python3 main.py' };
  }
  if (fs.existsSync(legacyMain)) {
    return { bin: 'python3', baseArgs: [legacyMain], label: 'python3 legacy_python/main.py' };
  }
  if (fs.existsSync(path.join(ROOT_DIR, 'agent_p', 'main.py'))) {
    return { bin: 'python3', baseArgs: ['-m', 'agent_p.main'], label: 'python3 -m agent_p.main' };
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
  if (!ALLOWED_AGENT_P_COMMANDS.has(command)) {
    return { ok: false, error: `Command "${command}" is not in the Agent-P CLI allowlist.` };
  }

  if (command === 'ask-file' && argv[1]) {
    const resolved = path.resolve(ROOT_DIR, argv[1]);
    if (!resolved.startsWith(ROOT_DIR + path.sep)) {
      return { ok: false, error: 'File path must remain inside the workspace root.' };
    }
  }

  return { ok: true, command, argv };
}

export function parseAgentPCoreRunBody(rawBody: unknown):
  | {
      ok: true;
      prompt: string;
      pinnedAgent: string | null;
      raceAgents: string[];
      model: string | null;
      effort: string;
      mode: string;
      bypassDiet: boolean;
    }
  | { ok: false; error: string } {
  const body = (rawBody ?? {}) as {
    prompt?: unknown;
    agent?: unknown;
    raceAgents?: unknown;
    model?: unknown;
    effort?: unknown;
    mode?: unknown;
    bypassDiet?: unknown;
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
    if (!ALLOWED_AGENT_P_CORE_AGENTS.has(clean)) {
      return { ok: false, error: `Invalid race agent "${item}".` };
    }
    if (!raceAgents.includes(clean)) raceAgents.push(clean);
  }

  let pinnedAgent: string | null = null;
  if (typeof body.agent === 'string' && body.agent.trim() && body.agent.trim() !== 'auto') {
    const clean = body.agent.trim().toLowerCase();
    if (!ALLOWED_AGENT_P_CORE_AGENTS.has(clean)) {
      return { ok: false, error: `Invalid agent "${body.agent}".` };
    }
    pinnedAgent = clean;
  }

  const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
  const model = rawModel && SAFE_MODEL_SLUG_RE.test(rawModel) ? rawModel : null;

  const rawEffort = typeof body.effort === 'string' ? body.effort.trim().toLowerCase() : 'medium';
  const effort = ALLOWED_AGENT_P_EFFORTS.has(rawEffort) ? rawEffort : 'medium';

  const rawMode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'build';
  const mode = ALLOWED_AGENT_P_MODES.has(rawMode) ? rawMode : 'build';

  const bypassDiet = body.bypassDiet === true;

  return { ok: true, prompt, pinnedAgent, raceAgents, model, effort, mode, bypassDiet };
}

export function createAgentPCoreExecutors(pythonRunner: PythonRunnerConfig | null, hasAgentPCore: boolean) {
  async function runAgentPCorePython<T = Record<string, unknown>>(
    script: string,
    stdinPayload?: unknown,
    timeoutMs = 12000
  ): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
    if (!hasAgentPCore) {
      return { ok: false, reason: 'agent_p_core package not present' };
    }
    const pyBin = pythonRunner?.bin || process.env.AGENT_P_PYTHON_BIN?.trim() || 'python3';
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
          done({ ok: false, reason: 'agent_p_core timed out' });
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
              reason: stderr.trim().split(/\r?\n/).pop() || 'agent_p_core returned invalid JSON',
            });
          }
        });

        child.stdin.write(JSON.stringify(stdinPayload ?? {}));
        child.stdin.end();
      } catch (err) {
        done({ ok: false, reason: err instanceof Error ? err.message : 'agent_p_core spawn error' });
      }
    });
  }

  function runAgentPCorePythonStream<T = Record<string, unknown>>(
    script: string,
    stdinPayload: unknown,
    onEvent: (event: Record<string, unknown>) => void,
    timeoutMs = 125000,
    signal?: AbortSignal
  ): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
    if (!hasAgentPCore) {
      return Promise.resolve({ ok: false, reason: 'agent_p_core package not present' });
    }
    const pyBin = pythonRunner?.bin || process.env.AGENT_P_PYTHON_BIN?.trim() || 'python3';
    return new Promise((resolve) => {
      let stdoutBuf = '';
      let lastNonEventLine = '';
      let stderr = '';
      let settled = false;
      const EVENT_PREFIX = '__AGENT_P_EVENT__';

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
          done({ ok: false, reason: 'agent_p_core timed out' });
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
              reason: stderr.trim().split(/\r?\n/).pop() || 'agent_p_core returned invalid JSON',
            });
          }
        });

        child.stdin.write(JSON.stringify(stdinPayload ?? {}));
        child.stdin.end();
      } catch (err) {
        done({ ok: false, reason: err instanceof Error ? err.message : 'agent_p_core spawn error' });
      }
    });
  }

  return { runAgentPCorePython, runAgentPCorePythonStream };
}

export function buildAgentPCoreRunScript(emitEvents: boolean): string {
  return [
    'import json, sys, threading, time',
    'from concurrent.futures import ThreadPoolExecutor',
    'from pathlib import Path',
    'from agent_p_core.config import load_config',
    'from agent_p_core.engine import WakeupEngine, score_candidate',
    'from agent_p_core.token_diet import expand_surgical_attachments, is_diet_bypassed',
    'from agent_p_core.worktree import TaskWorktree, cleanup_worktree',
    'payload = json.loads(sys.stdin.read() or "{}")',
    'prompt = str(payload.get("prompt") or "").strip()',
    'pinned = payload.get("agent")',
    'race = payload.get("raceAgents") or []',
    'model = payload.get("model") or None',
    'effort = str(payload.get("effort") or "medium")',
    'mode = str(payload.get("mode") or "build")',
    'bypass_diet = bool(payload.get("bypassDiet", False))',
    'workdir = Path(payload.get("workdir") or ".").resolve()',
    'eng = WakeupEngine(load_config())',
    '_state = eng.store.load_state()',
    '_eff_bypass = is_diet_bypassed(_state, bypass_turn=bypass_diet)',
    '_surg = expand_surgical_attachments(prompt, workdir, bypass_diet=_eff_bypass)',
    'prompt = _surg.expanded_prompt',
    'if not _eff_bypass:',
    '    for _ev in (_surg.events or ()):',
    '        try:',
    '            eng.store.record_diet_event(',
    '                _state,',
    '                category=str(_ev.get("category") or "slice_saved_tokens"),',
    '                strategy=str(_ev.get("strategy") or "code_slice"),',
    '                label=str(_ev.get("label") or "attachment"),',
    '                original_tokens=int(_ev.get("original_tokens") or 0),',
    '                compressed_tokens=int(_ev.get("compressed_tokens") or 0),',
    '                saved_tokens=int(_ev.get("saved_tokens") or 0),',
    '                language=str(_ev.get("language") or ""),',
    '                preview_note=str(_ev.get("preview_note") or ""),',
    '            )',
    '        except Exception:',
    '            pass',
    '_ev_lock = threading.Lock()',
    `EMIT = ${emitEvents ? 'True' : 'False'}`,
    'def emit(evt):',
    '    if not EMIT:',
    '        return',
    '    with _ev_lock:',
    '        print("__AGENT_P_EVENT__" + json.dumps(evt, ensure_ascii=False), flush=True)',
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
