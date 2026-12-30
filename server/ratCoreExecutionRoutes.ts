import type { Express } from 'express';
import { CHAT_VIEW_KEYS, getRatReadCache, invalidateAround } from './ratReadCache.ts';
import { MODEL, ROOT_DIR } from './env.ts';
import { formatApiError, getAiClient, getGeminiApiKey } from './gemini.ts';
import { runGroup } from './childGroups.ts';
import {
  AGENT_RUN_TIMEOUT_MS,
  buildRatCoreRunScript,
  parseRatCoreRunBody,
  sanitizeArgv,
  type PythonRunnerConfig,
  type createRatCoreExecutors,
} from './ratCoreExecutors.ts';
import {
  buildStubCoreRunResult,
  isStubModeEnabled,
  streamStubCoreRun,
} from './stubMode.ts';


type GeminiClient = Pick<ReturnType<typeof getAiClient>, 'models'>;

async function runServerGeminiSingleFallback(
  prompt: string,
  mode: string = 'build',
  makeClient: () => GeminiClient = getAiClient,
  localReason = '',
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const startedMs = Date.now();
  const modeDirectives: Record<string, string> = {
    build: 'Mode: BUILD. Provide direct, concrete implementation code or patch steps.',
    plan: 'Mode: PLAN (read-only). Provide a crisp step-by-step engineering plan and verification checklist without fabricating edits.',
    architect:
      'Mode: ARCHITECT (read-only). Focus on system boundaries, trade-offs, data flow, and clean component architecture.',
    ask: 'Mode: ASK (read-only Q&A). Answer clearly and concisely without proposing unsolicited file changes.',
  };
  const modeDirective = modeDirectives[mode] ?? modeDirectives.build;

  try {
    const ai = makeClient();
    const response = await ai.models.generateContent({
      model: MODEL,
      contents: prompt,
      config: {
        systemInstruction: `You are the Gemini agent inside RAT Desk. ${modeDirective} Reply in crisp English unless the user explicitly writes in another language. Use fenced code blocks when sharing code. Never fabricate git diffs or command outputs. No emojis.`,
        // A closed tab stops the call instead of letting it run (and bill) to the end.
        ...(signal ? { abortSignal: signal } : {}),
      },
    });
    const text = (response.text ?? '').trim() || '(no output)';
    const seconds = Number(((Date.now() - startedMs) / 1000).toFixed(2));
    const totalTokens =
      (response.usageMetadata?.totalTokenCount as number | undefined) ??
      Math.max(1, Math.round((prompt.length + text.length) / 4));
    const taskId = `gemini-api-${Date.now()}`;
    const candidate = {
      task_id: taskId,
      agent: 'gemini',
      version: MODEL,
      verdict: 'low',
      exit_code: 0,
      seconds,
      tokens: totalTokens,
      // Whole: cutting it at 12000 characters dropped the end of a long answer without a word.
      response: text,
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
    // Gemini stood in for local rat; when it fails too, say why rat failed as well.
    return {
      ok: false,
      available: true,
      mode: 'unavailable',
      reason: localReason ? `${formatted.message} (Gemini stood in because local rat failed: ${localReason})` : formatted.message,
    };
  }
}

const NAME_THE_CHAT = 'Name the chat: project and chatId of a RAT chat.';

/** The chat a /trim or /handoff is for, as the Web Desk names it; undefined when it names none. */
export function chatTarget(body: unknown): { project: string; chatId: string } | undefined {
  const { project, chatId } = (body ?? {}) as { project?: unknown; chatId?: unknown };
  if (typeof project !== 'string' || !project.trim() || typeof chatId !== 'string' || !/^[\w.@-]{1,128}$/.test(chatId)) {
    return undefined;
  }
  return { project: project.trim().slice(0, 1024), chatId };
}

export function registerRatCoreExecutionRoutes(
  app: Express,
  pythonRunner: PythonRunnerConfig | null,
  executors: ReturnType<typeof createRatCoreExecutors>,
  opts: { execTimeoutMs?: number; heartbeatMs?: number; getAiClient?: () => GeminiClient } = {}
): void {
  const makeClient = opts.getAiClient ?? getAiClient;
  const execTimeoutMs = opts.execTimeoutMs ?? 12000;
  const heartbeatMs = opts.heartbeatMs ?? 15000;
  const { runRatCorePython, runRatCorePythonStream } = executors;
  // A turn, /undo or a rat command may change any chat or file; /trim and /handoff rewrite one chat. Each drops what
  // the Desk read before it, now and when it ends (reads used to stay stale for their whole 1.2–8 s TTL).
  const cache = getRatReadCache(executors);

  // 1. Execute single routed/pinned run OR multi-agent --race on isolated worktrees (JSON)
  app.post('/api/rat-core/run', async (req, res) => {
    const parsed = parseRatCoreRunBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ ok: false, available: true, mode: 'unavailable', reason: parsed.error });
      return;
    }
    invalidateAround(cache, res);

    const { prompt, pinnedAgent, raceAgents, model, effort, mode, bypassDiet } = parsed;

    if (isStubModeEnabled()) {
      res.json(buildStubCoreRunResult({ prompt, pinnedAgent, raceAgents, mode }));
      return;
    }

    const script = buildRatCoreRunScript(false);

    // A closed tab should stop the agents, not leave them running for up to two minutes.
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    const result = await runRatCorePython(
      script,
      { prompt, agent: pinnedAgent, raceAgents, model, effort, mode, bypassDiet, workdir: ROOT_DIR },
      AGENT_RUN_TIMEOUT_MS,
      controller.signal
    );
    if (controller.signal.aborted) return;

    const rawData = result.ok
      ? (result.data as { schema?: string; ok?: boolean; operation?: string; payload?: Record<string, unknown>; error?: string; reason?: string; [key: string]: unknown })
      : null;
    const executionEnvelope = rawData?.schema === 'rat.execution/1' ? rawData : null;
    const parsedData = executionEnvelope
      ? (executionEnvelope.payload as { ok?: boolean; reason?: string; [key: string]: unknown })
      : rawData;
    const executionOk = executionEnvelope ? executionEnvelope.ok : parsedData?.ok;

    const shouldUseServerGemini =
      Boolean(getGeminiApiKey()) &&
      raceAgents.length < 2 &&
      (!result.ok || !executionOk) &&
      (pinnedAgent === null || pinnedAgent === 'gemini');

    if (shouldUseServerGemini) {
      const localReason = !result.ok ? result.reason : (executionEnvelope?.error ?? parsedData?.reason ?? '');
      const fallback = await runServerGeminiSingleFallback(prompt, mode, makeClient, String(localReason), controller.signal);
      if (controller.signal.aborted) return;
      res.json(fallback);
      return;
    }

    if (!result.ok) {
      res.json({ ok: false, available: false, mode: 'unavailable', reason: result.reason });
      return;
    }
    if (!executionOk) {
      res.json({ ok: false, available: true, mode: 'unavailable', reason: executionEnvelope?.error ?? parsedData?.reason ?? 'Execution failed.' });
      return;
    }
    res.json(parsedData);
  });

  // 1b. Live SSE streaming execution with real rat runtime feedback events
  app.post('/api/rat-core/run/stream', async (req, res) => {
    const parsed = parseRatCoreRunBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ ok: false, available: true, mode: 'unavailable', reason: parsed.error });
      return;
    }
    invalidateAround(cache, res);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // Without this nginx-style proxies hold every progress event back until the run ends.
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeSse = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };
    // A quiet agent turn sends nothing for a minute or more; proxies close an idle stream.
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, heartbeatMs);
    heartbeat.unref();

    const controller = new AbortController();
    res.on('close', () => {
      clearInterval(heartbeat);
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    const { prompt, pinnedAgent, raceAgents, model, effort, mode, bypassDiet } = parsed;

    if (isStubModeEnabled()) {
      await streamStubCoreRun({
        prompt,
        pinnedAgent,
        raceAgents,
        mode,
        writeSse,
        signal: controller.signal,
      });
      if (!res.writableEnded) {
        res.end();
      }
      return;
    }

    const script = buildRatCoreRunScript(true);

    const result = await runRatCorePythonStream(
      script,
      { prompt, agent: pinnedAgent, raceAgents, model, effort, mode, bypassDiet, workdir: ROOT_DIR },
      (evt) => {
        const data = evt && typeof evt.data === 'object' && evt.data !== null
          ? evt.data
          : evt;
        writeSse('progress', data);
      },
      AGENT_RUN_TIMEOUT_MS,
      controller.signal
    );

    const rawData = result.ok
      ? (result.data as { schema?: string; ok?: boolean; operation?: string; payload?: Record<string, unknown>; error?: string; reason?: string; [key: string]: unknown })
      : null;
    const executionEnvelope = rawData?.schema === 'rat.execution/1' ? rawData : null;
    const parsedData = executionEnvelope
      ? (executionEnvelope.payload as { ok?: boolean; reason?: string; [key: string]: unknown })
      : rawData;
    const executionOk = executionEnvelope ? executionEnvelope.ok : parsedData?.ok;

    const shouldUseServerGemini =
      !controller.signal.aborted &&
      Boolean(getGeminiApiKey()) &&
      raceAgents.length < 2 &&
      (!result.ok || !executionOk) &&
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
      const localReason = !result.ok ? result.reason : (executionEnvelope?.error ?? parsedData?.reason ?? '');
      const fallback = await runServerGeminiSingleFallback(prompt, mode, makeClient, String(localReason), controller.signal);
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

    if (!result.ok || !executionOk) {
      writeSse('result', {
        ok: false,
        // As /api/rat-core/run: unavailable only when rat itself could not run, not when it reported a failure.
        available: result.ok,
        mode: 'unavailable',
        reason: result.ok ? (executionEnvelope?.error ?? parsedData?.reason ?? 'Execution failed.') : result.reason,
      });
      res.end();
      return;
    }

    writeSse('result', parsedData);
    res.end();
  });

  // 2. Zero-quota structured session handoff. Both act on the chat they are named: "the active chat" of the server's own
  // folder (the RAT checkout) was never the user's chat, and /trim rewrote it in place.
  app.post('/api/rat-core/handoff', async (req, res) => {
    const target = chatTarget(req.body);
    if (!target) {
      res.status(400).json({ ok: false, available: true, summary: '', tokens_before: 0, tokens_after: 0, used_ollama: false, reason: NAME_THE_CHAT });
      return;
    }
    invalidateAround(cache, res, CHAT_VIEW_KEYS);
    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.desk_turn import place',
      'from rat.engine import WakeupEngine',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'eng = WakeupEngine(load_config())',
      'state = eng.store.load_state()',
      'cid = str(payload["chatId"])',
      'try:',
      '    workdir = place(eng.store, state, str(payload["project"]), cid)',
      'except ValueError as exc:',
      '    print(json.dumps({"ok": False, "available": True, "reason": str(exc)}))',
      '    raise SystemExit(0)',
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

    const result = await runRatCorePython(script, target, 30000);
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

  // 2b. Zero-quota in-place /trim
  app.post('/api/rat-core/trim', async (req, res) => {
    const target = chatTarget(req.body);
    if (!target) {
      res.status(400).json({ ok: false, available: true, tokens_before: 0, tokens_after: 0, saved: 0, reason: NAME_THE_CHAT });
      return;
    }
    invalidateAround(cache, res, CHAT_VIEW_KEYS);
    const script = [
      'import json, sys',
      'from rat.config import load_config',
      'from rat.desk_turn import place',
      'from rat.engine import WakeupEngine',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'eng = WakeupEngine(load_config())',
      'state = eng.store.load_state()',
      'cid = str(payload["chatId"])',
      'try:',
      '    workdir = place(eng.store, state, str(payload["project"]), cid)',
      'except ValueError as exc:',
      '    print(json.dumps({"ok": False, "available": True, "reason": str(exc)}))',
      '    raise SystemExit(0)',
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

    const result = await runRatCorePython(script, target, 15000);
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

  // 3. Safe non-destructive reverse-patch check & apply
  app.post('/api/rat-core/undo', async (req, res) => {
    invalidateAround(cache, res);
    const body = (req.body ?? {}) as { patch?: unknown; apply?: unknown; taskId?: unknown };
    const patch = typeof body.patch === 'string' ? body.patch : '';
    const apply = body.apply === true;
    const taskId = typeof body.taskId === 'string' ? body.taskId : '';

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
      'from rat.config import load_config',
      'from rat.worktree import find_recorded_diff, undo_patch',
      'payload = json.loads(sys.stdin.read() or "{}")',
      'workdir = Path(payload.get("workdir") or ".").resolve()',
      'patch = str(payload.get("patch") or "")',
      'apply_flag = bool(payload.get("apply", False))',
      'full = find_recorded_diff(load_config().raw_dir, patch, str(payload.get("taskId") or "") or None)',
      'if full is None:',
      '    print(json.dumps({"ok": False, "applied": False, "message": "This diff does not match any recorded RAT run, so it was not applied."}))',
      '    raise SystemExit(0)',
      'ok, msg = undo_patch(workdir, full, apply=apply_flag)',
      'print(json.dumps({',
      '    "ok": bool(ok),',
      '    "applied": bool(ok and apply_flag),',
      '    "message": msg or ("Reverted cleanly." if (ok and apply_flag) else ("Clean reverse-apply verified." if ok else "Patch no longer applies cleanly.")),',
      '}, ensure_ascii=False))',
    ].join('\n');

    const result = await runRatCorePython<{ ok: boolean; applied: boolean; message: string }>(
      script,
      { workdir: ROOT_DIR, patch, apply, taskId },
      15000
    );
    if (!result.ok) {
      res.json({ ok: false, applied: false, message: result.reason });
      return;
    }
    res.json(result.data);
  });

  // 4. RAT Local Python CLI Bridge (rat.cli/1 envelope + exit code 0/1/2/3 preservation)
  app.post('/api/rat/exec', async (req, res) => {
    invalidateAround(cache, res);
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
          blocks: [
            { type: 'summary', data: { title: 'Invalid command', text: parsed.error, badge: 'exit 2' } },
          ],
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

    try {
      // Its own process group: a timeout also ends the agent CLIs `rat status` probes.
      const run = await runGroup(pythonRunner.bin, cliArgs, {
        cwd: ROOT_DIR,
        timeoutMs: execTimeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });
      if (run.spawnError || run.timedOut || run.code !== 0) {
        throw Object.assign(new Error(run.spawnError?.message ?? `Command failed: rat ${parsed.argv.join(' ')}`), {
          code: run.spawnError?.code ?? run.code ?? 1,
          stdout: run.stdout,
          stderr: run.stderr,
          timedOut: run.timedOut,
        });
      }
      const { stdout } = run;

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
            title: `RAT ${parsed.argv.join(' ')}`,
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
      const execErr = err as {
        code?: number | string;
        stdout?: string;
        stderr?: string;
        message?: string;
        timedOut?: boolean;
      };
      if (execErr.timedOut) {
        const secs = Math.round(execTimeoutMs / 100) / 10;
        const text = `rat ${parsed.argv.join(' ')} timed out after ${secs} s and was stopped.`;
        res.json({
          bridgeAvailable: true,
          envelope: {
            schema: 'rat.cli/1',
            command: parsed.command,
            argv: parsed.argv,
            ok: false,
            exit_code: 1,
            data: { error: text },
            view: {
              schema_version: 1,
              artifact_id: `cli:${parsed.command}`,
              revision: 1,
              title: 'Command timed out',
              blocks: [{ type: 'summary', data: { title: 'Timed out', text, badge: 'timeout' } }],
            },
            latency_ms: latencyMs,
            transport: 'python-cli',
          },
        });
        return;
      }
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
        const missing = /No module named ['"]?([\w.]+)/.exec(stderrText)?.[1];
        res.json({
          bridgeAvailable: false,
          reason:
            execErr.code === 'ENOENT'
              ? `Python (${pythonRunner.bin}) was not found. Install Python 3, run "uv sync" in the checkout, or set RAT_PYTHON_BIN.`
              : `The Python that runs rat (${pythonRunner.label}) is missing ${missing ? `the module "${missing}"` : 'a module'}. Run "uv sync" in the checkout, then reload.`,
          command: parsed.command,
          argv: parsed.argv,
          latency_ms: latencyMs,
        });
        return;
      }

      const numericExit =
        typeof execErr.code === 'number' && [0, 1, 2, 3].includes(execErr.code) ? execErr.code : 1;
      // A traceback's last line says what went wrong; the 20 lines above it buried that in the card.
      const stderrTrim = stderrText.trim();
      const headline = /^Traceback \(most recent call last\):/m.test(stderrTrim)
        ? stderrTrim.split(/\r?\n/).filter((l) => l.trim()).pop() || stderrTrim
        : stderrTrim;
      const errorText = headline || execErr.message || 'RAT CLI execution failed.';
      res.json({
        bridgeAvailable: true,
        envelope: {
          schema: 'rat.cli/1',
          command: parsed.command,
          argv: parsed.argv,
          ok: false,
          exit_code: numericExit,
          data: { error: errorText, ...(stderrTrim && stderrTrim !== errorText ? { stderr: stderrTrim } : {}) },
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
                  text: errorText,
                  badge: `exit ${numericExit}`,
                },
              },
              ...(stderrTrim && stderrTrim !== errorText
                ? [{ type: 'details', data: { title: 'Full error output', content: stderrTrim } }]
                : []),
            ],
          },
          latency_ms: latencyMs,
          transport: 'python-cli',
        },
      });
    }
  });
}
