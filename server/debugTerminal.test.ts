import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createApp } from '../server.ts';
import {
  buildSanitizedDebugEnv,
  parseDebugCommand,
  resolveDebugCwd,
  stripAnsi,
  tokenizeDebugCommand,
} from './debugTerminalParser.ts';

test('tokenizeDebugCommand parses quotes/escapes and rejects shell control operators', () => {
  const simple = tokenizeDebugCommand('git log -n 5 --oneline');
  assert.equal(simple.ok, true);
  if (simple.ok) {
    assert.deepEqual(simple.tokens, ['git', 'log', '-n', '5', '--oneline']);
  }

  const quoted = tokenizeDebugCommand(`echo "hello world" 'raw ; ok' foo\\ bar`);
  assert.equal(quoted.ok, true);
  if (quoted.ok) {
    assert.deepEqual(quoted.tokens, ['echo', 'hello world', 'raw ; ok', 'foo bar']);
  }

  // Reject shell injection metacharacters
  assert.equal(tokenizeDebugCommand('echo ok; id').ok, false);
  assert.equal(tokenizeDebugCommand('echo ok && id').ok, false);
  assert.equal(tokenizeDebugCommand('echo ok | sh').ok, false);
  assert.equal(tokenizeDebugCommand('echo $(whoami)').ok, false);
  assert.equal(tokenizeDebugCommand('echo "$(whoami)"').ok, false);
  assert.equal(tokenizeDebugCommand('echo `whoami`').ok, false);
  assert.equal(tokenizeDebugCommand('echo hi > /tmp/out').ok, false);
  assert.equal(tokenizeDebugCommand('echo hi\nid').ok, false);
  assert.equal(tokenizeDebugCommand('echo "unclosed').ok, false);
  assert.equal(tokenizeDebugCommand('   ').ok, false);
});

test('parseDebugCommand classifies built-ins and enforces allowlisted binaries', () => {
  const cdCmd = parseDebugCommand('cd server');
  assert.equal(cdCmd.ok, true);
  if (cdCmd.ok && cdCmd.kind === 'builtin') {
    assert.equal(cdCmd.name, 'cd');
    assert.deepEqual(cdCmd.args, ['server']);
  }

  const gitCmd = parseDebugCommand('git status -sb');
  assert.equal(gitCmd.ok, true);
  if (gitCmd.ok && gitCmd.kind === 'exec') {
    assert.equal(gitCmd.binary, 'git');
    assert.deepEqual(gitCmd.args, ['status', '-sb']);
  }

  // Disallow shells, destructive commands, and path-qualified executables
  assert.equal(parseDebugCommand('bash -c id').ok, false);
  assert.equal(parseDebugCommand('sh -c id').ok, false);
  assert.equal(parseDebugCommand('/bin/sh').ok, false);
  assert.equal(parseDebugCommand('./script.sh').ok, false);
  assert.equal(parseDebugCommand('rm -rf /').ok, false);
  assert.equal(parseDebugCommand('sudo ls').ok, false);
});

test('resolveDebugCwd confines directory navigation strictly inside workspace root', () => {
  const root = '/tmp/agent-p-workspace';
  const sub = resolveDebugCwd('.', 'server', root);
  assert.equal(sub.ok, true);
  if (sub.ok) {
    assert.equal(sub.relPath, 'server');
    assert.equal(sub.absPath, '/tmp/agent-p-workspace/server');
  }

  const back = resolveDebugCwd('server', '..', root);
  assert.equal(back.ok, true);
  if (back.ok) {
    assert.equal(back.relPath, '.');
  }

  // Reject path traversal, absolute paths, and sibling prefix tricks
  assert.equal(resolveDebugCwd('.', '../agent-p-workspace-evil', root).ok, false);
  assert.equal(resolveDebugCwd('server', '../../etc', root).ok, false);
  assert.equal(resolveDebugCwd('.', '/etc', root).ok, false);
  assert.equal(resolveDebugCwd('../outside', undefined, root).ok, false);
});

test('buildSanitizedDebugEnv strips API keys and secret variables while keeping safe runtime vars', () => {
  const clean = buildSanitizedDebugEnv({
    PATH: '/usr/bin:/bin',
    HOME: '/home/dev',
    GEMINI_API_KEY: 'super-secret-gemini-key',
    API_KEY: 'secret-api-key',
    AWS_SECRET_ACCESS_KEY: 'aws-secret',
    DATABASE_URL: 'postgres://user:pass@host/db',
  });
  assert.equal(clean.PATH, '/usr/bin:/bin');
  assert.equal(clean.HOME, '/home/dev');
  assert.equal(clean.GEMINI_API_KEY, undefined);
  assert.equal(clean.API_KEY, undefined);
  assert.equal(clean.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(clean.DATABASE_URL, undefined);
});

test('stripAnsi removes ANSI color sequences cleanly', () => {
  assert.equal(stripAnsi('\u001b[32mPASS\u001b[0m all tests'), 'PASS all tests');
});

test('Dev-only debug terminal routes stream safe commands and strip secrets in development', async (t) => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevSecret = process.env.GEMINI_API_KEY;
  process.env.NODE_ENV = 'development';
  process.env.GEMINI_API_KEY = 'TEST_SENTINEL_SECRET_DO_NOT_LEAK';

  t.after(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevSecret === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevSecret;
  });

  const { app, isProduction } = await createApp({ apiOnly: true });
  assert.equal(isProduction, false);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Health reports debugTerminalEnabled: true in development
  const healthRes = await fetch(`${baseUrl}/api/health`);
  const health = (await healthRes.json()) as { debugTerminalEnabled?: boolean };
  assert.equal(health.debugTerminalEnabled, true);

  // Info endpoint returns dev metadata
  const infoRes = await fetch(`${baseUrl}/api/debug/terminal/info`);
  assert.equal(infoRes.status, 200);
  const info = (await infoRes.json()) as { ok: boolean; devOnly: boolean; allowedCommands: string[] };
  assert.equal(info.ok, true);
  assert.equal(info.devOnly, true);
  assert.ok(info.allowedCommands.includes('git'));

  // Built-in cd works inside repo and blocks traversal outside repo
  const cdOk = await fetch(`${baseUrl}/api/debug/terminal/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'cd server', cwd: '.' }),
  });
  assert.equal(cdOk.status, 200);
  const cdOkJson = (await cdOk.json()) as { ok: boolean; cwd: string };
  assert.equal(cdOkJson.ok, true);
  assert.equal(cdOkJson.cwd, 'server');

  const cdEscape = await fetch(`${baseUrl}/api/debug/terminal/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'cd ../../etc', cwd: '.' }),
  });
  assert.equal(cdEscape.status, 400);

  // Shell injection is rejected with 400
  const injectRes = await fetch(`${baseUrl}/api/debug/terminal/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'echo ok; id', cwd: '.' }),
  });
  assert.equal(injectRes.status, 400);

  // Streaming SSE echo succeeds with stdout + exitCode 0
  const echoRes = await fetch(`${baseUrl}/api/debug/terminal/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'echo "hello debug"', cwd: '.' }),
  });
  assert.equal(echoRes.status, 200);
  assert.match(echoRes.headers.get('content-type') || '', /text\/event-stream/i);
  const sseBody = await echoRes.text();
  assert.match(sseBody, /event: meta/);
  assert.match(sseBody, /hello debug/);
  assert.match(sseBody, /event: done/);
  assert.match(sseBody, /"exitCode":0/);

  // Streaming SSE `ls` inside `server` completes cleanly without premature disconnect kill
  const lsRes = await fetch(`${baseUrl}/api/debug/terminal/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'ls', cwd: 'server' }),
  });
  assert.equal(lsRes.status, 200);
  const lsBody = await lsRes.text();
  assert.match(lsBody, /debugTerminalRoutes\.ts/);
  assert.match(lsBody, /"exitCode":0/);

  // Running `env` never leaks server secrets like GEMINI_API_KEY
  const envRes = await fetch(`${baseUrl}/api/debug/terminal/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'env', cwd: '.' }),
  });
  assert.equal(envRes.status, 200);
  const envBody = await envRes.text();
  assert.equal(envBody.includes('TEST_SENTINEL_SECRET_DO_NOT_LEAK'), false);
  assert.equal(envBody.includes('GEMINI_API_KEY'), false);
});

test('Production mode completely disables and omits debug terminal routes (404)', async (t) => {
  const { app, isProduction, attachDebugWebSocket } = await createApp({
    apiOnly: true,
    forceProduction: true,
  });
  assert.equal(isProduction, true);
  assert.equal(attachDebugWebSocket, undefined);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const healthRes = await fetch(`${baseUrl}/api/health`);
  const health = (await healthRes.json()) as { debugTerminalEnabled?: boolean };
  assert.equal(health.debugTerminalEnabled, false);

  const infoRes = await fetch(`${baseUrl}/api/debug/terminal/info`);
  assert.equal(infoRes.status, 404);

  const execRes = await fetch(`${baseUrl}/api/debug/terminal/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'pwd', cwd: '.' }),
  });
  assert.equal(execRes.status, 404);

  const killRes = await fetch(`${baseUrl}/api/debug/terminal/kill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId: 'dbg_123456' }),
  });
  assert.equal(killRes.status, 404);

  const ptyCaps = await fetch(`${baseUrl}/api/debug/terminal/pty/capabilities`);
  assert.equal(ptyCaps.status, 404);

  const ptyStart = await fetch(`${baseUrl}/api/debug/terminal/pty/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cols: 100, rows: 28 }),
  });
  assert.equal(ptyStart.status, 404);

  const geminiProxyProd = await fetch(`${baseUrl}/api/debug/terminal/gemini-proxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'hi' }),
  });
  assert.equal(geminiProxyProd.status, 404);
});

test('Dev-only interactive PTY launches a real shell with input, resize, and secret stripping', async (t) => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevSecret = process.env.GEMINI_API_KEY;
  const prevHistfile = process.env.HISTFILE;
  process.env.NODE_ENV = 'development';
  process.env.GEMINI_API_KEY = 'PTY_SENTINEL_SECRET_DO_NOT_LEAK';
  process.env.HISTFILE = '/dev/null';
  t.after(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevSecret === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevSecret;
    if (prevHistfile === undefined) delete process.env.HISTFILE;
    else process.env.HISTFILE = prevHistfile;
  });

  const { app } = await createApp({ apiOnly: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Capabilities report PTY available + shell name
  const capsRes = await fetch(`${baseUrl}/api/debug/terminal/pty/capabilities`);
  assert.equal(capsRes.status, 200);
  const caps = (await capsRes.json()) as {
    ok: boolean;
    ptySupported: boolean;
    devOnly: boolean;
    shellName: string;
  };
  assert.equal(caps.ok, true);
  assert.equal(caps.ptySupported, true);
  assert.equal(caps.devOnly, true);
  assert.ok(caps.shellName.length > 0);

  // Reject unauthenticated calls to dev-only gemini proxy
  const unauthProxy = await fetch(`${baseUrl}/api/debug/terminal/gemini-proxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'hi' }),
  });
  assert.equal(unauthProxy.status, 401);

  // Reject path traversal cwd
  const badCwdRes = await fetch(`${baseUrl}/api/debug/terminal/pty/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd: '../../etc' }),
  });
  assert.equal(badCwdRes.status, 400);

  // Launch real interactive shell in a PTY
  const startRes = await fetch(`${baseUrl}/api/debug/terminal/pty/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cols: 100, rows: 28 }),
  });
  assert.equal(startRes.status, 200);
  const started = (await startRes.json()) as {
    ok: boolean;
    sessionId: string;
    shellName: string;
  };
  assert.equal(started.ok, true);
  assert.match(started.sessionId, /^[a-f0-9]{32}$/);

  const streamAbort = new AbortController();
  const streamRes = await fetch(
    `${baseUrl}/api/debug/terminal/pty/stream?sessionId=${started.sessionId}`,
    { signal: streamAbort.signal }
  );
  assert.equal(streamRes.status, 200);
  const reader = streamRes.body!.getReader();
  const decoder = new TextDecoder();

  let decodedOutput = '';
  const readUntil = async (needle: string, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    let sseBuf = '';
    while (Date.now() < deadline && !decodedOutput.includes(needle)) {
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: undefined }), 200)
        ),
      ]);
      if (next.value) {
        sseBuf += decoder.decode(next.value, { stream: true });
        for (const line of sseBuf.split('\n')) {
          if (line.startsWith('data:')) {
            try {
              const obj = JSON.parse(line.slice(5).trim()) as { d?: string };
              if (obj.d) {
                decodedOutput += Buffer.from(obj.d, 'base64').toString('utf8');
              }
            } catch {
              // ignore partial lines
            }
          }
        }
        const lastNl = sseBuf.lastIndexOf('\n');
        sseBuf = lastNl >= 0 ? sseBuf.slice(lastNl + 1) : sseBuf;
      }
    }
  };

  try {
    // Run real shell commands including checking that server API secrets are stripped
    // and that `wakeup`, `Agent-P`, and `gemini` resolve on PATH inside the dev shell
    const inputRes = await fetch(`${baseUrl}/api/debug/terminal/pty/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: started.sessionId,
        data: 'echo "REAL_SHELL_OK:$GEMINI_API_KEY" && command -v wakeup && command -v p && gemini --version\n',
      }),
    });
    assert.equal(inputRes.status, 200);
    await readUntil('gemini-dev-proxy');
    assert.ok(decodedOutput.includes('REAL_SHELL_OK:'));
    assert.ok(decodedOutput.includes('wakeup'));
    assert.ok(decodedOutput.includes('p'));
    assert.ok(decodedOutput.includes('gemini-dev-proxy'));
    assert.equal(decodedOutput.includes('PTY_SENTINEL_SECRET_DO_NOT_LEAK'), false);

    // Resize PTY cleanly
    const resizeRes = await fetch(`${baseUrl}/api/debug/terminal/pty/resize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: started.sessionId, cols: 80, rows: 24 }),
    });
    assert.equal(resizeRes.status, 200);
    const resized = (await resizeRes.json()) as { ok: boolean; cols: number; rows: number };
    assert.equal(resized.ok, true);
    assert.equal(resized.cols, 80);
    assert.equal(resized.rows, 24);
  } finally {
    streamAbort.abort();
    await fetch(`${baseUrl}/api/debug/terminal/pty/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: started.sessionId }),
    });
  }
});

test('Dev-only WebSocket PTY transport delivers full-duplex input, resize, and UTF-8 env', async (t) => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevHistfile = process.env.HISTFILE;
  process.env.NODE_ENV = 'development';
  process.env.HISTFILE = '/dev/null';
  t.after(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevHistfile === undefined) delete process.env.HISTFILE;
    else process.env.HISTFILE = prevHistfile;
  });

  const { app, attachDebugWebSocket } = await createApp({ apiOnly: true });
  assert.equal(typeof attachDebugWebSocket, 'function');

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const detachWs = attachDebugWebSocket!(server);
  t.after(async () => {
    detachWs();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;

  // Reject WebSocket upgrade for invalid session ID
  await assert.rejects(
    new Promise<void>((resolve, reject) => {
      const badWs = new WebSocket(`${wsBaseUrl}/api/debug/terminal/pty/ws?sessionId=invalid`);
      badWs.once('open', () => {
        badWs.close();
        resolve();
      });
      badWs.once('error', (err) => reject(err));
    })
  );

  // Start a PTY session and attach over full-duplex WebSocket
  const startRes = await fetch(`${baseUrl}/api/debug/terminal/pty/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cols: 100, rows: 28 }),
  });
  assert.equal(startRes.status, 200);
  const started = (await startRes.json()) as { ok: boolean; sessionId: string };
  assert.equal(started.ok, true);

  let wsMetaTransport = '';
  let decodedOutput = '';

  const ws = new WebSocket(`${wsBaseUrl}/api/debug/terminal/pty/ws?sessionId=${started.sessionId}`);
  const wsOpen = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as { t?: string; d?: string; transport?: string };
      if (msg.t === 'meta' && msg.transport) {
        wsMetaTransport = msg.transport;
      } else if (msg.t === 'out' && typeof msg.d === 'string') {
        decodedOutput += Buffer.from(msg.d, 'base64').toString('utf8');
      }
    } catch {
      // ignore non-JSON frames
    }
  });

  const waitForOutput = async (needle: string, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !decodedOutput.includes(needle)) {
      await new Promise((r) => setTimeout(r, 40));
    }
  };

  try {
    await wsOpen;
    ws.send(JSON.stringify({ t: 'resize', cols: 90, rows: 26 }));
    ws.send(
      JSON.stringify({
        t: 'in',
        d: 'echo "WS_EMU_OK:$LANG:$TERM_PROGRAM" && stty size\n',
      })
    );

    await waitForOutput('26 90');
    assert.equal(wsMetaTransport, 'ws');
    assert.ok(decodedOutput.includes('WS_EMU_OK:'));
    assert.ok(decodedOutput.includes('UTF-8'));
    assert.ok(decodedOutput.includes('Agent-P-Dev-Terminal'));
    assert.ok(decodedOutput.includes('26 90'));
  } finally {
    ws.close();
    await fetch(`${baseUrl}/api/debug/terminal/pty/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: started.sessionId }),
    });
  }
});
