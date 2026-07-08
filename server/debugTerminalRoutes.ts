import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Express, Request, Response } from 'express';
import { ROOT_DIR } from './env.ts';
import {
  ALLOWED_DEBUG_BINARIES,
  buildSanitizedDebugEnv,
  parseDebugCommand,
  resolveDebugCwd,
  stripAnsi,
} from './debugTerminalParser.ts';
import {
  registerDebugTerminalPtyRoutes,
  type DebugTerminalPtyHandles,
} from './debugTerminalPtyRoutes.ts';

const EXECUTION_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_CONCURRENT_RUNS = 2;

interface ActiveRun {
  child: ChildProcess;
  startedAt: number;
  command: string;
}

function writeSse(res: Response, event: string, payload: Record<string, unknown>): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function formatHelpText(): string {
  const cmds = Array.from(ALLOWED_DEBUG_BINARIES).sort().join(', ');
  return [
    'Agent-P Dev Debug Terminal (development-only · excluded from production builds)',
    '',
    'Built-ins: cd <dir>, pwd, clear, help',
    `Allowlisted commands: ${cmds}`,
    '',
    'Notes:',
    '- Commands run directly via argv without a shell (pipes/chaining disabled).',
    '- Working directory is confined to the workspace root.',
    '- Server API keys and secret env vars are stripped from subprocesses.',
  ].join('\n');
}

function isRealDirectoryInsideRoot(candidateAbsPath: string): boolean {
  try {
    if (!fs.existsSync(candidateAbsPath) || !fs.statSync(candidateAbsPath).isDirectory()) {
      return false;
    }
    const realRoot = fs.realpathSync(ROOT_DIR);
    const realCandidate = fs.realpathSync(candidateAbsPath);
    return realCandidate === realRoot || realCandidate.startsWith(realRoot + path.sep);
  } catch {
    return false;
  }
}

export function registerDebugTerminalRoutes(app: Express): DebugTerminalPtyHandles {
  const activeRuns = new Map<string, ActiveRun>();
  const ptyHandles = registerDebugTerminalPtyRoutes(app);

  app.get('/api/debug/terminal/info', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      devOnly: true,
      rootName: path.basename(ROOT_DIR),
      cwd: '.',
      activeRuns: activeRuns.size,
      allowedCommands: Array.from(ALLOWED_DEBUG_BINARIES).sort(),
    });
  });

  app.post('/api/debug/terminal/kill', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { runId?: unknown };
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    if (!runId || !/^[a-zA-Z0-9_-]{4,64}$/.test(runId)) {
      res.status(400).json({ ok: false, error: 'Valid runId is required.' });
      return;
    }

    const active = activeRuns.get(runId);
    if (!active) {
      res.json({ ok: true, killed: false });
      return;
    }

    try {
      active.child.kill('SIGTERM');
      const fallbackKill = setTimeout(() => {
        if (!active.child.killed) {
          try {
            active.child.kill('SIGKILL');
          } catch {
            // ignore already-exited child
          }
        }
      }, 1500);
      fallbackKill.unref();
      res.json({ ok: true, killed: true });
    } catch {
      res.json({ ok: true, killed: false });
    }
  });

  app.post('/api/debug/terminal/exec', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { command?: unknown; cwd?: unknown };
    const rawCommand = typeof body.command === 'string' ? body.command : '';
    const rawCwd = typeof body.cwd === 'string' ? body.cwd : '.';

    const cwdCheck = resolveDebugCwd(rawCwd, undefined, ROOT_DIR);
    if (!cwdCheck.ok) {
      res.status(400).json({ ok: false, error: cwdCheck.error });
      return;
    }
    if (!isRealDirectoryInsideRoot(cwdCheck.absPath)) {
      res.status(400).json({ ok: false, error: 'Working directory does not exist inside workspace root.' });
      return;
    }

    const parsed = parseDebugCommand(rawCommand);
    if (!parsed.ok) {
      res.status(400).json({ ok: false, error: parsed.error });
      return;
    }

    // Handle lightweight synchronous built-ins before spawning
    if (parsed.kind === 'builtin') {
      if (parsed.name === 'help') {
        res.json({
          ok: true,
          builtin: 'help',
          cwd: cwdCheck.relPath,
          stdout: formatHelpText(),
          stderr: '',
          exitCode: 0,
          durationMs: 0,
        });
        return;
      }
      if (parsed.name === 'clear') {
        res.json({
          ok: true,
          builtin: 'clear',
          cwd: cwdCheck.relPath,
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 0,
        });
        return;
      }
      if (parsed.name === 'pwd') {
        const displayPath = cwdCheck.relPath === '.' ? path.basename(ROOT_DIR) : `${path.basename(ROOT_DIR)}/${cwdCheck.relPath}`;
        res.json({
          ok: true,
          builtin: 'pwd',
          cwd: cwdCheck.relPath,
          stdout: displayPath,
          stderr: '',
          exitCode: 0,
          durationMs: 0,
        });
        return;
      }
      if (parsed.name === 'cd') {
        const target = parsed.args[0] ?? '';
        const nextCwd = resolveDebugCwd(cwdCheck.relPath, target, ROOT_DIR);
        if (!nextCwd.ok) {
          res.status(400).json({ ok: false, error: nextCwd.error });
          return;
        }
        if (!isRealDirectoryInsideRoot(nextCwd.absPath)) {
          res.status(400).json({ ok: false, error: `Directory not found inside workspace: ${target || '.'}` });
          return;
        }
        res.json({
          ok: true,
          builtin: 'cd',
          cwd: nextCwd.relPath,
          stdout: '',
          stderr: '',
          exitCode: 0,
          durationMs: 0,
        });
        return;
      }
      return;
    }

    if (activeRuns.size >= MAX_CONCURRENT_RUNS) {
      res.status(429).json({
        ok: false,
        error: `Too many active debug terminal commands (max ${MAX_CONCURRENT_RUNS}). Stop a running command first.`,
      });
      return;
    }

    const runId = `dbg_${crypto.randomBytes(6).toString('hex')}`;
    const startedAt = Date.now();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    writeSse(res, 'meta', {
      runId,
      cwd: cwdCheck.relPath,
      binary: parsed.binary,
      args: parsed.args,
    });

    let child: ChildProcess;
    try {
      child = spawn(parsed.binary, parsed.args, {
        cwd: cwdCheck.absPath,
        shell: false,
        env: buildSanitizedDebugEnv(process.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      writeSse(res, 'error', {
        message: err instanceof Error ? err.message : 'Failed to start command.',
      });
      res.end();
      return;
    }

    activeRuns.set(runId, { child, startedAt, command: rawCommand });

    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let finished = false;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      activeRuns.delete(runId);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 1500).unref();
    }, EXECUTION_TIMEOUT_MS);
    timeoutTimer.unref();

    const handleChunk = (streamName: 'stdout' | 'stderr', buf: Buffer) => {
      if (finished || truncated) return;
      const remaining = MAX_OUTPUT_BYTES - totalBytes;
      if (remaining <= 0) {
        truncated = true;
        writeSse(res, 'stderr', {
          text: `\n[output truncated at ${Math.round(MAX_OUTPUT_BYTES / 1024)} KB]\n`,
        });
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        return;
      }
      const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
      totalBytes += slice.length;
      const cleanText = stripAnsi(slice.toString('utf8'));
      if (cleanText) {
        writeSse(res, streamName, { text: cleanText });
      }
      if (buf.length > remaining) {
        truncated = true;
        writeSse(res, 'stderr', {
          text: `\n[output truncated at ${Math.round(MAX_OUTPUT_BYTES / 1024)} KB]\n`,
        });
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => handleChunk('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => handleChunk('stderr', chunk));

    child.on('error', (err) => {
      cleanup();
      const message =
        (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? `Binary "${parsed.binary}" is not installed on this host.`
          : err.message;
      writeSse(res, 'error', { message });
      res.end();
    });

    child.on('close', (code, signal) => {
      cleanup();
      writeSse(res, 'done', {
        runId,
        cwd: cwdCheck.relPath,
        exitCode: typeof code === 'number' ? code : signal ? 130 : 1,
        signal: signal ?? null,
        timedOut,
        truncated,
        durationMs: Date.now() - startedAt,
      });
      res.end();
    });

    // On Node 18+/Express 5, `req` emits 'close' as soon as the POST body is consumed;
    // listen on `res` so we only terminate the child when the SSE client actually disconnects.
    res.on('close', () => {
      if (!finished && !res.writableEnded) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        cleanup();
      }
    });
  });

  return ptyHandles;
}
