import fs from 'node:fs';
import path from 'node:path';
import { killGroup, runGroup, spawnGroup } from './childGroups.ts';
import { secretRefusal } from './secretGuard.ts';
import { DESK_WORKER_MAX_TIMEOUT_MS, DeskWorkerPool, OVERSIZE_ANSWER, deskWorkerEnabled } from './deskWorker.ts';
import {
  ALLOWED_RAT_COMMANDS,
  ALLOWED_RAT_CORE_AGENTS,
  ALLOWED_RAT_EFFORTS,
  ALLOWED_RAT_MODES,
  ROOT_DIR,
  SAFE_MODEL_SLUG_RE,
} from './env.ts';

/** A Web Desk route kept in rat/desk/<module>.py, run as `python -m rat.desk <module>.<function>`. */
export interface DeskRoute {
  readonly route: string;
}

/** Names a function of rat/desk (e.g. `status.get_rat_core_status`) for runRatCorePython in place of a script. */
export function deskRoute(route: string): DeskRoute {
  return Object.freeze({ route });
}

/** The interpreter arguments for a script (`-c <script>`) or a Desk route (`-m rat.desk <route>`). */
export function pythonArgs(script: string | DeskRoute): string[] {
  return typeof script === 'string' ? ['-c', script] : ['-m', 'rat.desk', script.route];
}

export interface PythonRunnerConfig {
  bin: string;
  baseArgs: string[];
  label: string;
  /** A setting that could not be used (an RAT_CLI_ENTRY that is not there), said at start-up and in /api/health. */
  problem?: string;
}

export function hasRatCorePackage(): boolean {
  return fs.existsSync(path.join(ROOT_DIR, 'rat', 'cli.py'));
}

/** The checkout's virtualenv interpreter (`uv sync` creates it), if there is one. */
export function venvPython(root: string = ROOT_DIR): string | null {
  const candidates =
    process.platform === 'win32'
      ? [path.join(root, '.venv', 'Scripts', 'python.exe')]
      : [path.join(root, '.venv', 'bin', 'python')];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

export function detectPythonRunner(
  env: NodeJS.ProcessEnv = process.env,
  root: string = ROOT_DIR
): PythonRunnerConfig | null {
  const customBin = env.RAT_PYTHON_BIN?.trim();
  const customEntry = env.RAT_CLI_ENTRY?.trim();
  const rootMain = path.join(root, 'main.py');
  const legacyMain = path.join(root, 'legacy_python', 'main.py');
  // The CLI is the `rat` package (rat/__main__.py -> rat.cli); there is no rat.main module.
  const hasRatPackage = fs.existsSync(path.join(root, 'rat', '__main__.py'));

  // RAT_CLI_ENTRY used to count only beside RAT_PYTHON_BIN, and one that was not there was dropped silently.
  let problem: string | undefined;
  if (customEntry) {
    const resolvedEntry = path.resolve(root, customEntry);
    if (!resolvedEntry.startsWith(root + path.sep)) {
      problem = `RAT_CLI_ENTRY=${customEntry} is outside the checkout (${root}), so it is not used; rat runs as -m rat.`;
    } else if (!fs.existsSync(resolvedEntry)) {
      problem = `RAT_CLI_ENTRY=${customEntry} does not exist in ${root}, so it is not used; rat runs as -m rat.`;
    } else {
      const bin = customBin || venvPython(root) || 'python3';
      return { bin, baseArgs: [resolvedEntry], label: `${customBin || path.basename(bin)} ${customEntry}` };
    }
  }

  if (customBin) {
    return { bin: customBin, baseArgs: ['-m', 'rat'], label: `${customBin} -m rat`, ...(problem ? { problem } : {}) };
  }

  if (fs.existsSync(rootMain)) {
    return { bin: 'python3', baseArgs: [rootMain], label: 'python3 main.py' };
  }
  if (fs.existsSync(legacyMain)) {
    return { bin: 'python3', baseArgs: [legacyMain], label: 'python3 legacy_python/main.py' };
  }
  if (hasRatPackage) {
    const venv = venvPython(root);
    const extra = problem ? { problem } : {};
    if (venv) return { bin: venv, baseArgs: ['-m', 'rat'], label: '.venv python -m rat', ...extra };
    return { bin: 'python3', baseArgs: ['-m', 'rat'], label: 'python3 -m rat', ...extra };
  }
  return null;
}

export interface PythonBridgeProbe {
  /** null until the probe has finished. */
  ok: boolean | null;
  error?: string;
}

/**
 * Whether the runner's Python can import rat at all. Naming a runner is not enough: a RAT_PYTHON_BIN
 * that does not exist, or a system python3 without rat's dependencies, fails every rat route.
 */
export async function probePythonBridge(runner: PythonRunnerConfig | null): Promise<PythonBridgeProbe> {
  if (!runner) return { ok: false, error: 'No Python runner for rat was found (no rat/ package in the checkout).' };
  const run = await runGroup(runner.bin, ['-c', 'import rat.cli'], {
    cwd: ROOT_DIR,
    timeoutMs: 20_000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (run.spawnError) {
    return {
      ok: false,
      error: `${runner.bin} could not be started (${run.spawnError.code ?? run.spawnError.message}). Run "uv sync" in the checkout, or set RAT_PYTHON_BIN to a Python 3 that has rat's dependencies.`,
    };
  }
  if (run.timedOut) return { ok: false, error: `${runner.label} took over 20 s to import rat.` };
  if (run.code !== 0) {
    const last = run.stderr.trim().split(/\r?\n/).pop() || `exit ${run.code}`;
    return { ok: false, error: `${runner.label} cannot import rat: ${last}. Run "uv sync" in the checkout.` };
  }
  return { ok: true };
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
  for (const [i, item] of rawArgv.entries()) {
    const n = i + 1;
    if (typeof item !== 'string') {
      return { ok: false, error: `Argument ${n} is not a string; every argument must be one.` };
    }
    const trimmed = item.trim();
    // "Invalid or empty argument." did not say which one, or what was wrong with it.
    if (!trimmed) return { ok: false, error: `Argument ${n} is empty.` };
    if (trimmed.length > 512) {
      return { ok: false, error: `Argument ${n} is ${trimmed.length} characters; the limit is 512.` };
    }
    if (trimmed.includes('\0')) return { ok: false, error: `Argument ${n} contains a NUL character.` };
    argv.push(trimmed);
  }

  const command = argv[0];
  if (!ALLOWED_RAT_COMMANDS.has(command)) {
    return { ok: false, error: `Command "${command}" is not in the RAT CLI allowlist.` };
  }

  return { ok: true, command, argv };
}

export const MAX_RUN_PROMPT_CHARS = 200_000;
/** How long one agent turn may take, from /api/rat-core/run and from chat's local fallback alike. */
export const AGENT_RUN_TIMEOUT_MS = 125_000;

function timedOutReason(timeoutMs: number): string {
  return `rat timed out after ${Math.round(timeoutMs / 100) / 10} s and was stopped.`;
}

export function parseRatCoreRunBody(rawBody: unknown):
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
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt) {
    return { ok: false, error: 'Prompt is required.' };
  }
  const secret = secretRefusal(prompt);
  if (secret) return { ok: false, error: secret };
  // Cutting a prompt silently dropped the end of pasted logs and the actual question.
  if (prompt.length > MAX_RUN_PROMPT_CHARS) {
    return {
      ok: false,
      error: `Prompt is ${prompt.length} characters; the limit is ${MAX_RUN_PROMPT_CHARS}. Attach the file with @path instead.`,
    };
  }

  // A race sent as "claude,gemini" (or with a non-string lane) used to be dropped and the run auto-routed.
  if (body.raceAgents !== undefined && body.raceAgents !== null && !Array.isArray(body.raceAgents)) {
    return { ok: false, error: 'raceAgents must be a list of lane names, e.g. ["claude", "ollama"].' };
  }
  const rawRace = Array.isArray(body.raceAgents) ? body.raceAgents : [];
  const raceAgents: string[] = [];
  for (const item of rawRace) {
    if (typeof item !== 'string') {
      return { ok: false, error: `raceAgents must be a list of lane names; got ${JSON.stringify(item)} in it.` };
    }
    const clean = item.trim().toLowerCase();
    if (!ALLOWED_RAT_CORE_AGENTS.has(clean)) {
      return { ok: false, error: `Invalid race agent "${item}".` };
    }
    if (!raceAgents.includes(clean)) raceAgents.push(clean);
  }

  let pinnedAgent: string | null = null;
  const agentClean = typeof body.agent === 'string' ? body.agent.trim().toLowerCase() : '';
  if (agentClean && agentClean !== 'auto') {
    const clean = agentClean;
    if (!ALLOWED_RAT_CORE_AGENTS.has(clean)) {
      return { ok: false, error: `Invalid agent "${body.agent}".` };
    }
    pinnedAgent = clean;
  }

  // rat races only with two or more lanes; one race lane used to be dropped and the run auto-routed.
  if (raceAgents.length === 1) {
    if (pinnedAgent && pinnedAgent !== raceAgents[0]) {
      return {
        ok: false,
        error: `agent "${pinnedAgent}" and the single race lane "${raceAgents[0]}" disagree; give one of them, or two or more race lanes.`,
      };
    }
    pinnedAgent = raceAgents[0];
    raceAgents.length = 0;
  }

  // A model or effort that could not be used ran anyway, on the lane's default model at medium effort.
  const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
  if (rawModel && !SAFE_MODEL_SLUG_RE.test(rawModel)) {
    return {
      ok: false,
      error: `Model "${rawModel.slice(0, 100)}" is not a model name (letters, digits and . _ : / - only, up to 80); see /api/rat-core/models.`,
    };
  }
  const model = rawModel || null;

  const rawEffort = typeof body.effort === 'string' && body.effort.trim() ? body.effort.trim().toLowerCase() : 'medium';
  if (!ALLOWED_RAT_EFFORTS.has(rawEffort)) {
    return { ok: false, error: `Unknown effort "${body.effort}". Use one of: ${[...ALLOWED_RAT_EFFORTS].join(', ')}.` };
  }
  const effort = rawEffort;

  const rawMode = typeof body.mode === 'string' && body.mode.trim() ? body.mode.trim().toLowerCase() : 'build';
  // Falling back to build turned a misspelt read-only mode into the one mode that edits files.
  if (!ALLOWED_RAT_MODES.has(rawMode)) {
    return { ok: false, error: `Unknown mode "${body.mode}". Use one of: ${[...ALLOWED_RAT_MODES].join(', ')}.` };
  }
  const mode = rawMode;

  const bypassDiet = body.bypassDiet === true;

  return { ok: true, prompt, pinnedAgent, raceAgents, model, effort, mode, bypassDiet };
}

/** What a rat process printed, as the routes read it: the last stdout line is one JSON object, else stderr says why. */
export function parseRatOutput<T>(stdout: string, stderr: string): { ok: true; data: T } | { ok: false; reason: string } {
  const lastLine = stdout.trim().split(/\r?\n/).pop() || '';
  try {
    const parsed = JSON.parse(lastLine) as unknown;
    // Every rat script prints one JSON object; a bare number or a cut line is not one.
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return { ok: true, data: parsed as T };
  } catch {
    return { ok: false, reason: stderr.trim().split(/\r?\n/).pop() || 'rat returned invalid JSON' };
  }
}

export function createRatCoreExecutors(
  pythonRunner: PythonRunnerConfig | null,
  hasRatCore: boolean,
  opts: { deskWorkers?: DeskWorkerPool | null } = {}
) {
  // Short Desk routes go to long-lived `python -m rat.desk --serve` workers (server/deskWorker.ts); null = never.
  let pool: DeskWorkerPool | null | undefined = opts.deskWorkers;
  const workerPool = (pyBin: string): DeskWorkerPool | null => {
    if (pool === undefined) pool = new DeskWorkerPool({ pyBin, timedOutReason });
    return pool;
  };

  async function runRatCorePython<T = Record<string, unknown>>(
    script: string | DeskRoute,
    stdinPayload?: unknown,
    timeoutMs = 12000,
    signal?: AbortSignal
  ): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
    if (!hasRatCore) {
      return { ok: false, reason: 'rat package not present' };
    }
    const pyBin = pythonRunner?.bin || process.env.RAT_PYTHON_BIN?.trim() || 'python3';
    if (typeof script !== 'string' && timeoutMs <= DESK_WORKER_MAX_TIMEOUT_MS && deskWorkerEnabled()) {
      const workers = workerPool(pyBin);
      if (workers) {
        const outcome = await workers.run(script.route, stdinPayload ?? {}, timeoutMs, signal);
        if (outcome.kind === 'done') return parseRatOutput<T>(outcome.out, outcome.err);
        if (outcome.kind === 'failed') return { ok: false, reason: outcome.reason };
        // 'unavailable': no worker could start; this request spawns its own process as before.
      }
    }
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
        const child = spawnGroup(pyBin, pythonArgs(script), {
          cwd: ROOT_DIR,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        });

        const handleAbort = () => {
          killGroup(child);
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
          killGroup(child);
          done({ ok: false, reason: timedOutReason(timeoutMs) });
        }, timeoutMs);

        // setEncoding decodes through a StringDecoder, so a character split across chunks stays whole.
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        // The result is the LAST line, so past the cap keep the tail, not the head.
        let cut = false;
        child.stdout.on('data', (chunk: string) => {
          stdout += chunk;
          if (stdout.length > MAX_BYTES * 2) {
            stdout = stdout.slice(-MAX_BYTES);
            cut = true;
          }
        });
        child.stderr.on('data', (chunk: string) => {
          stderr += chunk;
          if (stderr.length > 65536) stderr = stderr.slice(-32768);
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', handleAbort);
          done({ ok: false, reason: err.message });
        });
        child.on('close', () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', handleAbort);
          // As the Desk worker does (rat/desk/serve.py): when the answer was cut, that is the reason it cannot be read.
          done(parseRatOutput<T>(stdout, cut ? `${stderr}\n${OVERSIZE_ANSWER}` : stderr));
        });

        child.stdin.write(JSON.stringify(stdinPayload ?? {}));
        child.stdin.end();
      } catch (err) {
        done({ ok: false, reason: err instanceof Error ? err.message : 'rat spawn error' });
      }
    });
  }

  function runRatCorePythonStream<T = Record<string, unknown>>(
    script: string | DeskRoute,
    stdinPayload: unknown,
    onEvent: (event: Record<string, unknown>) => void,
    timeoutMs = 125000,
    signal?: AbortSignal,
    /** On abort, stop the process but answer with what it printed as it ended (a stopped turn says whether it was
     * stored) instead of answering at once; killGroup's SIGKILL bounds the wait to about 2 s. */
    opts: { settleOnExit?: boolean } = {}
  ): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
    if (!hasRatCore) {
      return Promise.resolve({ ok: false, reason: 'rat package not present' });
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
        const child = spawnGroup(pyBin, ['-u', ...pythonArgs(script)], {
          cwd: ROOT_DIR,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
        });

        const handleAbort = () => {
          killGroup(child);
          if (!opts.settleOnExit) done({ ok: false, reason: 'Request cancelled by client' });
        };
        if (signal) {
          if (signal.aborted) {
            killGroup(child);
            done({ ok: false, reason: 'Request cancelled by client' }); // it could not have started anything
            return;
          }
          signal.addEventListener('abort', handleAbort, { once: true });
        }

        const timer = setTimeout(() => {
          killGroup(child);
          done({ ok: false, reason: timedOutReason(timeoutMs) });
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

        // setEncoding decodes through a StringDecoder, so a character split across chunks stays whole.
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          stdoutBuf += chunk;
          const lines = stdoutBuf.split(/\r?\n/);
          stdoutBuf = lines.pop() ?? '';
          for (const ln of lines) {
            processLine(ln);
          }
        });
        child.stderr.on('data', (chunk: string) => {
          stderr += chunk;
          if (stderr.length > 65536) stderr = stderr.slice(-32768);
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
            const parsed = JSON.parse(lastNonEventLine) as unknown;
            // Same rule as runRatCorePython: the result is one JSON object, not a bare number or list.
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
            done({ ok: true, data: parsed as T });
          } catch {
            done({
              ok: false,
              reason: stderr.trim().split(/\r?\n/).pop() || 'rat returned invalid JSON',
            });
          }
        });

        child.stdin.write(JSON.stringify(stdinPayload ?? {}));
        child.stdin.end();
      } catch (err) {
        done({ ok: false, reason: err instanceof Error ? err.message : 'rat spawn error' });
      }
    });
  }

  return { runRatCorePython, runRatCorePythonStream };
}

export const NAME_THE_PROJECT =
  'Name the project: "project" (its folder name or path, as the Web Desk names it). A run never works in the server\'s own folder.';

/** The project a run, /undo or the chat fallback works in, as the caller names it; '' when none. rat resolves it. */
export function projectOf(body: unknown): string {
  const project = body && typeof body === 'object' ? (body as { project?: unknown }).project : undefined;
  return typeof project === 'string' ? project.trim().slice(0, 1024) : '';
}

export function buildRatCoreRunScript(emitEvents: boolean): string {
  return [
    'import os',
    ...(emitEvents ? ['os.environ["RAT_EMIT_EVENTS"] = "1"'] : []),
    'from rat.application import main',
    'raise SystemExit(main())',
  ].join('\n');
}
