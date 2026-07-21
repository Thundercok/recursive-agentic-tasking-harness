import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import type { Express, Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { FREE_FALLBACK_MODEL, MODEL, ROOT_DIR } from './env.ts';
import { formatApiError, getAiClient, getGeminiApiKey } from './gemini.ts';
import { recordPrepaidUsage } from './localStore.ts';
import { buildStubTerminalGeminiReply, isStubModeEnabled } from './stubMode.ts';
import { checkRequest, guardConfigFromEnv } from './requestGuard.ts';

const SAFE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'TERM',
  'COLORTERM',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'RAT_STATE_DIR',
  'VIRTUAL_ENV',
  'CONDA_PREFIX',
  'PYTHONPATH',
];

const SECRET_NAME_RE = /(KEY|_TOKEN$|SECRET|PASSWORD|PASSWD|CREDENTIAL)/;

export type ResolvedDebugCwd =
  | { ok: true; absPath: string; relPath: string }
  | { ok: false; error: string };

export function resolveDebugCwd(
  currentRelCwd: string | undefined,
  target: string | undefined,
  rootDir: string
): ResolvedDebugCwd {
  const normalizedRoot = path.resolve(rootDir);
  const rawCurrent =
    typeof currentRelCwd === 'string' && currentRelCwd.trim() ? currentRelCwd.trim() : '.';
  if (rawCurrent.includes('\0') || (target && target.includes('\0'))) {
    return { ok: false, error: 'Invalid directory path.' };
  }
  const baseAbs = path.resolve(normalizedRoot, rawCurrent);
  if (baseAbs !== normalizedRoot && !baseAbs.startsWith(normalizedRoot + path.sep)) {
    return { ok: false, error: 'Current working directory escapes workspace root.' };
  }
  let nextAbs = baseAbs;
  if (target !== undefined) {
    const trimmedTarget = target.trim();
    if (!trimmedTarget || trimmedTarget === '~') {
      nextAbs = normalizedRoot;
    } else if (path.isAbsolute(trimmedTarget)) {
      return { ok: false, error: 'Absolute paths are not allowed; stay inside the workspace root.' };
    } else {
      nextAbs = path.resolve(baseAbs, trimmedTarget);
    }
  }
  if (nextAbs !== normalizedRoot && !nextAbs.startsWith(normalizedRoot + path.sep)) {
    return { ok: false, error: 'Directory escapes workspace root.' };
  }
  return { ok: true, absPath: nextAbs, relPath: path.relative(normalizedRoot, nextAbs) || '.' };
}

export function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  return a === '::1' || /^127\./.test(a);
}

export function buildSanitizedDebugEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { NO_COLOR: '1', CI: '1', TERM: 'dumb' };
  for (const key of SAFE_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === 'string' && val.length > 0) {
      clean[key] = val;
    }
  }
  // rat's own settings, so `rat` in the shell routes and caps as the desk does; never a key or token.
  for (const [key, val] of Object.entries(sourceEnv)) {
    if (!/^(RAT|WAKEUP)_/.test(key) || SECRET_NAME_RE.test(key)) continue;
    if (typeof val === 'string' && val.length > 0) clean[key] = val;
  }
  return clean;
}

const ALLOWED_SHELL_PATHS = new Set([
  '/bin/zsh',
  '/usr/bin/zsh',
  '/opt/homebrew/bin/zsh',
  '/bin/bash',
  '/usr/bin/bash',
  '/opt/homebrew/bin/bash',
  '/bin/sh',
]);

const SESSION_ID_RE = /^[a-f0-9]{16,64}$/;
const MAX_PTY_SESSIONS = 2;
const MAX_INPUT_BYTES = 8 * 1024;
const MAX_BACKLOG_CHUNKS = 400;
const IDLE_TIMEOUT_MS = 20 * 60 * 1000;

interface PtySession {
  id: string;
  shellName: string;
  cwd: string;
  cols: number;
  rows: number;
  proc: ChildProcess;
  clients: Set<Response>;
  wsClients: Set<WebSocket>;
  backlog: string[];
  exited: boolean;
  exitCode: number | null;
  lastActivityAt: number;
}

interface PtyCapability {
  pythonBin: string | null;
  shellBin: string;
  shellName: string;
}

let cachedCap: PtyCapability | null = null;

function resolveInteractiveShell(): string {
  const hostShell = process.env.SHELL?.trim();
  if (hostShell && ALLOWED_SHELL_PATHS.has(hostShell) && fs.existsSync(hostShell)) {
    return hostShell;
  }
  for (const candidate of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return '/bin/sh';
}

export function detectPtyCapability(): PtyCapability {
  if (cachedCap) return cachedCap;

  const shellBin = resolveInteractiveShell();
  const shellName = path.basename(shellBin);

  let pythonBin: string | null = null;
  for (const bin of ['python3', 'python']) {
    const probe = spawnSync(bin, ['-c', 'import pty; print("OK")'], {
      cwd: ROOT_DIR,
      timeout: 2000,
      encoding: 'utf8',
    });
    if (probe.status === 0 && probe.stdout.includes('OK')) {
      pythonBin = bin;
      break;
    }
  }

  cachedCap = { pythonBin, shellBin, shellName };
  return cachedCap;
}

function clampDim(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? Math.round(value) : fallback;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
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

function buildShellPtyEnv(
  shellBin: string,
  proxyConfig?: { url: string; token: string }
): NodeJS.ProcessEnv {
  const env = buildSanitizedDebugEnv(process.env);
  delete env.NO_COLOR;
  delete env.CI;
  env.SHELL = shellBin;
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'RAT-Dev-Terminal';
  if (!env.LANG || !/utf-?8/i.test(env.LANG)) {
    env.LANG = 'C.UTF-8';
  }
  env.PYTHONUNBUFFERED = '1';
  if (process.env.HISTFILE) {
    env.HISTFILE = process.env.HISTFILE;
  }
  if (proxyConfig) {
    env.RAT_DEV_GEMINI_URL = proxyConfig.url;
    env.RAT_DEV_GEMINI_TOKEN = proxyConfig.token;
    if (!env.WAKEUP_ORDER) {
      env.WAKEUP_ORDER = 'agy-claude,agy-gemini,agy-orch,claude,ollama,gemini';
    }
  }

  const pathParts: string[] = [];

  // 1. Prefer workspace .venv/bin if present
  const venvDir = path.join(ROOT_DIR, '.venv');
  const venvBin = path.join(venvDir, 'bin');
  if (fs.existsSync(venvBin)) {
    env.VIRTUAL_ENV = venvDir;
    pathParts.push(venvBin);
  }

  // 2. Keep host PATH so locally installed `rat` / `p` / `wakeup` / agent CLIs take precedence
  if (env.PATH) {
    pathParts.push(env.PATH);
  }

  // 3. Append dev-only repo shims (`rat`, `p`, `wakeup`, `gemini`) as fallback when not already on PATH
  const devBinDir = path.join(ROOT_DIR, 'server', 'devBin');
  if (fs.existsSync(devBinDir)) {
    try {
      for (const entry of fs.readdirSync(devBinDir)) {
        const full = path.join(devBinDir, entry);
        if (fs.statSync(full).isFile()) {
          fs.chmodSync(full, 0o755);
        }
      }
    } catch {
      // ignore chmod failures on read-only filesystems
    }
    pathParts.push(devBinDir);
  }
  env.PATH = pathParts.join(':');

  // Expose workspace root and any .venv site-packages on PYTHONPATH for `python3 -m rat.cli`
  const pyParts: string[] = [];
  const venvLibDir = path.join(venvDir, 'lib');
  if (fs.existsSync(venvLibDir)) {
    try {
      for (const entry of fs.readdirSync(venvLibDir)) {
        if (entry.startsWith('python')) {
          const sitePkg = path.join(venvLibDir, entry, 'site-packages');
          if (fs.existsSync(sitePkg)) {
            pyParts.push(sitePkg);
          }
        }
      }
    } catch {
      // ignore unreadable venv lib
    }
  }
  pyParts.push(ROOT_DIR);
  if (env.PYTHONPATH) {
    pyParts.push(env.PYTHONPATH);
  }
  env.PYTHONPATH = pyParts.join(':');

  return env;
}

function writeSse(res: Response, event: string, payload: Record<string, unknown>): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function sendBridgeFrame(proc: ChildProcess, frame: Record<string, unknown>): boolean {
  if (!proc.stdin || proc.stdin.destroyed || proc.killed) return false;
  try {
    proc.stdin.write(JSON.stringify(frame) + '\n');
    return true;
  } catch {
    return false;
  }
}

function sendWsJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // ignore closed socket race
  }
}

export interface DebugTerminalPtyHandles {
  attachWebSocket: (server: HttpServer) => () => void;
}

export function registerDebugTerminalPtyRoutes(
  app: Express,
  opts: {
    idleTimeoutMs?: number;
    reapEveryMs?: number;
    getAiClient?: () => Pick<ReturnType<typeof getAiClient>, 'models'>;
  } = {}
): DebugTerminalPtyHandles {
  const makeAiClient = opts.getAiClient ?? getAiClient;
  const idleTimeoutMs = opts.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const sessions = new Map<string, PtySession>();
  const devProxyToken = crypto.randomBytes(24).toString('hex');

  const isAuthorizedProxyRequest = (req: Request): boolean => {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) return false;
    const provided = Buffer.from(auth.slice(7).trim(), 'utf8');
    const expected = Buffer.from(devProxyToken, 'utf8');
    if (provided.length !== expected.length) return false;
    return crypto.timingSafeEqual(provided, expected);
  };

  const teardownSession = (sessionId: string, reason?: string) => {
    const sess = sessions.get(sessionId);
    if (!sess) return;
    if (reason) {
      for (const client of sess.clients) writeSse(client, 'error', { message: reason });
      for (const ws of sess.wsClients) sendWsJson(ws, { t: 'error', message: reason });
    }
    sessions.delete(sessionId);
    sendBridgeFrame(sess.proc, { t: 'kill' });
    try {
      sess.proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    const hardKill = setTimeout(() => {
      if (sess.proc.exitCode === null) {
        try {
          sess.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, 1500);
    hardKill.unref();

    for (const client of sess.clients) {
      if (!client.writableEnded) {
        writeSse(client, 'exit', { code: sess.exitCode ?? 0 });
        client.end();
      }
    }
    sess.clients.clear();

    for (const ws of sess.wsClients) {
      sendWsJson(ws, { t: 'exit', code: sess.exitCode ?? 0 });
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    sess.wsClients.clear();
  };

  const reaper = setInterval(() => {
    const now = Date.now();
    for (const [id, sess] of sessions.entries()) {
      // A shell someone has open (a long build, a quiet `sleep`) is not idle; only one nobody watches is.
      const watched = !sess.exited && sess.clients.size + sess.wsClients.size > 0;
      if (!watched && now - sess.lastActivityAt > idleTimeoutMs) {
        teardownSession(id, `This shell was closed after ${Math.round(idleTimeoutMs / 60_000)} minutes with no input or output.`);
      }
    }
  }, opts.reapEveryMs ?? 60_000);
  reaper.unref();

  // The terminal is a shell with no login. A dev desk opened to the network (HOST=0.0.0.0 plus
  // RAT_ALLOWED_HOSTS) let any machine there start one; only this machine may.
  app.use('/api/debug/terminal', (req: Request, res: Response, next) => {
    if (isLoopbackAddress(req.socket.remoteAddress)) {
      next();
      return;
    }
    res.status(403).json({ ok: false, error: 'The debug terminal only answers on this machine (open the desk via localhost).' });
  });

  app.get('/api/debug/terminal/pty/capabilities', (_req: Request, res: Response) => {
    const cap = detectPtyCapability();
    res.json({
      ok: true,
      devOnly: true,
      ptySupported: Boolean(cap.pythonBin),
      shellName: cap.shellName,
      activeSessions: sessions.size,
      rootName: path.basename(ROOT_DIR),
    });
  });

  app.post('/api/debug/terminal/pty/start', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      cols?: unknown;
      rows?: unknown;
      cwd?: unknown;
    };

    const cap = detectPtyCapability();
    if (!cap.pythonBin) {
      res.status(503).json({ ok: false, error: 'Python 3 with stdlib pty is required for the dev shell.' });
      return;
    }

    const rawCwd = typeof body.cwd === 'string' ? body.cwd : '.';
    const cwdCheck = resolveDebugCwd(rawCwd, undefined, ROOT_DIR);
    if (!cwdCheck.ok || !isRealDirectoryInsideRoot(cwdCheck.absPath)) {
      res.status(400).json({ ok: false, error: 'Working directory must stay inside workspace root.' });
      return;
    }

    const cols = clampDim(body.cols, 20, 320, 100);
    const rows = clampDim(body.rows, 6, 120, 30);

    // The oldest shell makes room; it used to end showing only "exit 0", as if it had finished.
    let closedSessionId: string | undefined;
    if (sessions.size >= MAX_PTY_SESSIONS) {
      closedSessionId = sessions.keys().next().value;
      if (closedSessionId) {
        teardownSession(
          closedSessionId,
          `This shell was closed because another terminal was opened: two terminals (${MAX_PTY_SESSIONS}) run at once at most.`
        );
      }
    }

    const bridgePath = path.join(ROOT_DIR, 'server', 'ptyBridge.py');
    const localPort = req.socket.localPort || Number(process.env.PORT) || 3000;
    const proxyUrl = `http://127.0.0.1:${localPort}/api/debug/terminal/gemini-proxy`;
    const proc = spawn(cap.pythonBin, [bridgePath, String(cols), String(rows), cap.shellBin, '-i'], {
      cwd: cwdCheck.absPath,
      shell: false,
      env: buildShellPtyEnv(cap.shellBin, { url: proxyUrl, token: devProxyToken }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const sessionId = crypto.randomBytes(16).toString('hex');
    const session: PtySession = {
      id: sessionId,
      shellName: cap.shellName,
      cwd: cwdCheck.relPath,
      cols,
      rows,
      proc,
      clients: new Set(),
      wsClients: new Set(),
      backlog: [],
      exited: false,
      exitCode: null,
      lastActivityAt: Date.now(),
    };
    sessions.set(sessionId, session);

    // A bridge that died before its exit was noticed (OOM kill, crash) makes our next input write fail
    // with EPIPE; unhandled, that error ended the whole server. 'close' below reports the exit.
    proc.stdin?.on('error', () => {});
    proc.on('error', (err) => {
      for (const client of session.clients) writeSse(client, 'error', { message: `Shell bridge failed: ${err.message}` });
      for (const ws of session.wsClients) sendWsJson(ws, { t: 'error', message: `Shell bridge failed: ${err.message}` });
    });

    if (proc.stdout) {
      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        if (!line.trim()) return;
        let msg: { t?: string; d?: string; code?: number; message?: string };
        try {
          msg = JSON.parse(line) as { t?: string; d?: string; code?: number; message?: string };
        } catch {
          return;
        }
        session.lastActivityAt = Date.now();
        if (msg.t === 'out' && typeof msg.d === 'string') {
          session.backlog.push(msg.d);
          if (session.backlog.length > MAX_BACKLOG_CHUNKS) {
            session.backlog.splice(0, session.backlog.length - MAX_BACKLOG_CHUNKS);
          }
          for (const client of session.clients) {
            writeSse(client, 'out', { d: msg.d });
          }
          for (const ws of session.wsClients) {
            sendWsJson(ws, { t: 'out', d: msg.d });
          }
        } else if (msg.t === 'exit') {
          session.exited = true;
          session.exitCode = typeof msg.code === 'number' ? msg.code : 0;
          for (const client of session.clients) {
            writeSse(client, 'exit', { code: session.exitCode });
            client.end();
          }
          session.clients.clear();
          for (const ws of session.wsClients) {
            sendWsJson(ws, { t: 'exit', code: session.exitCode });
            try {
              ws.close();
            } catch {
              // ignore
            }
          }
          session.wsClients.clear();
          sessions.delete(sessionId);
        } else if (msg.t === 'error' && typeof msg.message === 'string') {
          for (const client of session.clients) {
            writeSse(client, 'error', { message: msg.message });
          }
          for (const ws of session.wsClients) {
            sendWsJson(ws, { t: 'error', message: msg.message });
          }
        }
      });
    }

    proc.on('close', (code) => {
      if (!session.exited) {
        session.exited = true;
        session.exitCode = typeof code === 'number' ? code : 0;
        for (const client of session.clients) {
          writeSse(client, 'exit', { code: session.exitCode });
          client.end();
        }
        session.clients.clear();
        for (const ws of session.wsClients) {
          sendWsJson(ws, { t: 'exit', code: session.exitCode });
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
        session.wsClients.clear();
      }
      sessions.delete(sessionId);
    });

    res.json({
      ok: true,
      sessionId,
      shellName: session.shellName,
      cwd: session.cwd,
      cols,
      rows,
      ...(closedSessionId ? { closedSessionId } : {}),
    });
  });

  app.get('/api/debug/terminal/pty/stream', (req: Request, res: Response) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
    if (!SESSION_ID_RE.test(sessionId)) {
      res.status(400).json({ ok: false, error: 'Invalid sessionId.' });
      return;
    }

    const session = sessions.get(sessionId);
    if (!session) {
      res.status(404).json({ ok: false, error: 'PTY session not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    writeSse(res, 'meta', {
      sessionId: session.id,
      shellName: session.shellName,
      cols: session.cols,
      rows: session.rows,
    });

    for (const chunkB64 of session.backlog) {
      writeSse(res, 'out', { d: chunkB64 });
    }

    if (session.exited) {
      writeSse(res, 'exit', { code: session.exitCode ?? 0 });
      res.end();
      return;
    }

    session.clients.add(res);
    session.lastActivityAt = Date.now();

    const keepalive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, 20_000);
    keepalive.unref();

    res.on('close', () => {
      clearInterval(keepalive);
      session.clients.delete(res);
      session.lastActivityAt = Date.now();
    });
  });

  app.post('/api/debug/terminal/pty/input', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { sessionId?: unknown; data?: unknown };
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const data = typeof body.data === 'string' ? body.data : '';

    if (!SESSION_ID_RE.test(sessionId)) {
      res.status(400).json({ ok: false, error: 'Invalid sessionId.' });
      return;
    }
    if (!data || Buffer.byteLength(data, 'utf8') > MAX_INPUT_BYTES) {
      res.status(400).json({ ok: false, error: 'Input payload is empty or exceeds size limit.' });
      return;
    }

    const session = sessions.get(sessionId);
    if (!session || session.exited) {
      res.status(404).json({ ok: false, error: 'PTY session not found.' });
      return;
    }

    session.lastActivityAt = Date.now();
    const sent = sendBridgeFrame(session.proc, {
      t: 'in',
      d: Buffer.from(data, 'utf8').toString('base64'),
    });
    res.json({ ok: sent });
  });

  app.post('/api/debug/terminal/pty/resize', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { sessionId?: unknown; cols?: unknown; rows?: unknown };
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!SESSION_ID_RE.test(sessionId)) {
      res.status(400).json({ ok: false, error: 'Invalid sessionId.' });
      return;
    }

    const session = sessions.get(sessionId);
    if (!session || session.exited) {
      res.status(404).json({ ok: false, error: 'PTY session not found.' });
      return;
    }

    session.cols = clampDim(body.cols, 20, 320, session.cols);
    session.rows = clampDim(body.rows, 6, 120, session.rows);
    session.lastActivityAt = Date.now();
    sendBridgeFrame(session.proc, { t: 'resize', cols: session.cols, rows: session.rows });
    res.json({ ok: true, cols: session.cols, rows: session.rows });
  });

  app.post('/api/debug/terminal/pty/stop', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { sessionId?: unknown };
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!SESSION_ID_RE.test(sessionId)) {
      res.status(400).json({ ok: false, error: 'Invalid sessionId.' });
      return;
    }
    teardownSession(sessionId);
    res.json({ ok: true });
  });

  // Dev-only loopback proxy for `server/devBin/gemini` so `wakeup` can run turns without exposing GEMINI_API_KEY to the shell
  app.post('/api/debug/terminal/gemini-proxy', async (req: Request, res: Response) => {
    if (!isAuthorizedProxyRequest(req)) {
      res.status(401).json({ ok: false, error: 'Unauthorized dev proxy request.' });
      return;
    }

    const body = (req.body ?? {}) as { prompt?: unknown; model?: unknown };
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt || prompt.length > 64_000) {
      res.status(400).json({ ok: false, error: 'Prompt must be between 1 and 64000 characters.' });
      return;
    }

    const requestedModel =
      typeof body.model === 'string' && /^gemini-[a-z0-9._-]+$/i.test(body.model.trim())
        ? body.model.trim()
        : MODEL;

    if (isStubModeEnabled()) {
      const stubReply = buildStubTerminalGeminiReply(prompt, requestedModel);
      res.json({ ok: true, text: stubReply.text, model: stubReply.model, stub: true });
      return;
    }

    if (!getGeminiApiKey()) {
      res.status(503).json({ ok: false, error: 'GEMINI_API_KEY is not configured on the server.' });
      return;
    }

    // These turns spend the server's key like a chat turn, so they count on the prepaid meter too.
    const bill = (r: { text?: string; usageMetadata?: { totalTokenCount?: number } }, model: string) =>
      recordPrepaidUsage(
        'agent',
        r.usageMetadata?.totalTokenCount ?? Math.max(1, Math.round((prompt.length + (r.text ?? '').length) / 4)),
        model
      );

    try {
      const ai = makeAiClient();
      const response = await ai.models.generateContent({
        model: requestedModel,
        contents: prompt,
      });
      bill(response, requestedModel);
      res.json({ ok: true, text: response.text ?? '', model: requestedModel });
    } catch (err) {
      if (requestedModel !== FREE_FALLBACK_MODEL) {
        try {
          const ai = makeAiClient();
          const fallback = await ai.models.generateContent({
            model: FREE_FALLBACK_MODEL,
            contents: prompt,
          });
          bill(fallback, FREE_FALLBACK_MODEL);
          res.json({ ok: true, text: fallback.text ?? '', model: FREE_FALLBACK_MODEL });
          return;
        } catch {
          // fall through to primary error formatting
        }
      }
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ ok: false, error: formatted.message });
    }
  });

  // Dev-only full-duplex WebSocket PTY transport for real-time terminal emulation
  const attachWebSocket = (server: HttpServer): (() => void) => {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

    const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      } catch {
        socket.destroy();
        return;
      }

      if (parsedUrl.pathname !== '/api/debug/terminal/pty/ws') {
        // Nothing else takes upgrades here (Vite runs without its WebSocket): answer, or the client hangs.
        if (server.listenerCount('upgrade') <= 1) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          socket.destroy();
        }
        return;
      }

      if (
        !isLoopbackAddress(req.socket.remoteAddress) ||
        checkRequest(req.method || 'GET', req.headers, guardConfigFromEnv(), { upgrade: true })
      ) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const sessionId = (parsedUrl.searchParams.get('sessionId') || '').trim();
      if (!SESSION_ID_RE.test(sessionId)) {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const session = sessions.get(sessionId);
      if (!session) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        session.wsClients.add(ws);
        session.lastActivityAt = Date.now();

        sendWsJson(ws, {
          t: 'meta',
          sessionId: session.id,
          shellName: session.shellName,
          cols: session.cols,
          rows: session.rows,
          transport: 'ws',
        });

        for (const chunkB64 of session.backlog) {
          sendWsJson(ws, { t: 'out', d: chunkB64 });
        }

        if (session.exited) {
          sendWsJson(ws, { t: 'exit', code: session.exitCode ?? 0 });
          ws.close();
          return;
        }

        ws.on('message', (raw) => {
          if (session.exited) return;
          let msg: { t?: string; d?: unknown; cols?: unknown; rows?: unknown };
          try {
            msg = JSON.parse(raw.toString('utf8')) as {
              t?: string;
              d?: unknown;
              cols?: unknown;
              rows?: unknown;
            };
          } catch {
            return;
          }

          session.lastActivityAt = Date.now();
          if (msg.t === 'in' && typeof msg.d === 'string' && msg.d.length > 0) {
            if (Buffer.byteLength(msg.d, 'utf8') > MAX_INPUT_BYTES) {
              // Say so instead of dropping the input without a word.
              sendWsJson(ws, {
                t: 'error',
                message: `Input over ${MAX_INPUT_BYTES / 1024} KB was not sent to the shell.`,
              });
              return;
            }
            sendBridgeFrame(session.proc, {
              t: 'in',
              d: Buffer.from(msg.d, 'utf8').toString('base64'),
            });
          } else if (msg.t === 'resize') {
            session.cols = clampDim(msg.cols, 20, 320, session.cols);
            session.rows = clampDim(msg.rows, 6, 120, session.rows);
            sendBridgeFrame(session.proc, { t: 'resize', cols: session.cols, rows: session.rows });
          } else if (msg.t === 'ping') {
            sendWsJson(ws, { t: 'pong' });
          }
        });

        ws.on('close', () => {
          session.wsClients.delete(ws);
          session.lastActivityAt = Date.now();
        });
      });
    };

    server.on('upgrade', onUpgrade);
    return () => {
      server.off('upgrade', onUpgrade);
      wss.close();
      // Server shutdown: end every shell, or the bridges and their shells outlive the server.
      for (const id of [...sessions.keys()]) teardownSession(id);
    };
  };

  return { attachWebSocket };
}
