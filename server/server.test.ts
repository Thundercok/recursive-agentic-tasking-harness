import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { resolveContainedPath } from './env.ts';
import { buildRatCoreRunScript, parseRatCoreRunBody, sanitizeArgv } from './ratCoreExecutors.ts';

test('sanitizeArgv enforces CLI allowlist and length bounds', () => {
  const valid = sanitizeArgv(['status', '--json']);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.command, 'status');
    assert.deepEqual(valid.argv, ['status', '--json']);
  }

  assert.equal(sanitizeArgv([]).ok, false);
  assert.equal(sanitizeArgv(['bash', '-c', 'whoami']).ok, false);
  assert.equal(sanitizeArgv(['status', 'bad\0arg']).ok, false);
  assert.equal(sanitizeArgv(Array.from({ length: 25 }, () => 'status')).ok, false);
  // The Python CLI has no ask-file subcommand, so it is refused outright.
  assert.equal(sanitizeArgv(['ask-file', '../../etc/passwd']).ok, false);
  assert.equal(sanitizeArgv(['ask-file', 'README.md']).ok, false);
});

test('parseRatCoreRunBody validates agents, race lanes, model slugs, effort, and mode', () => {
  assert.equal(parseRatCoreRunBody({}).ok, false);
  assert.equal(parseRatCoreRunBody({ prompt: '   ' }).ok, false);
  assert.equal(parseRatCoreRunBody({ prompt: 'fix bug', agent: 'evil-shell' }).ok, false);
  assert.equal(
    parseRatCoreRunBody({ prompt: 'fix bug', raceAgents: ['claude', 'unknown-agent'] }).ok,
    false
  );

  const parsed = parseRatCoreRunBody({
    prompt: '  audit routes  ',
    agent: 'auto',
    raceAgents: ['Claude', 'gemini', 'claude'],
    model: 'claude-sonnet-4-5',
    effort: 'HIGH',
    mode: 'architect',
  });
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.prompt, 'audit routes');
    assert.equal(parsed.pinnedAgent, null);
    assert.deepEqual(parsed.raceAgents, ['claude', 'gemini']);
    assert.equal(parsed.model, 'claude-sonnet-4-5');
    assert.equal(parsed.effort, 'high');
    assert.equal(parsed.mode, 'architect');
  }

  // An unsafe model slug or unknown effort is refused rather than passed to subprocesses or replaced silently
  assert.equal(parseRatCoreRunBody({ prompt: 'check', model: 'bad; rm -rf /' }).ok, false);
  assert.equal(parseRatCoreRunBody({ prompt: 'check', effort: 'invalid' }).ok, false);
  const defaults = parseRatCoreRunBody({ prompt: 'check' });
  assert.equal(defaults.ok, true);
  if (defaults.ok) {
    assert.equal(defaults.model, null);
    assert.equal(defaults.effort, 'medium');
    assert.equal(defaults.mode, 'build');
  }

  // A misspelt read-only mode ("pln") used to run as build, the one mode that edits files.
  const badMode = parseRatCoreRunBody({ prompt: 'check', mode: 'pln' });
  assert.equal(badMode.ok, false);
  if (!badMode.ok) assert.match(badMode.error, /"pln".*build, plan, architect, ask/);
});

test('resolveContainedPath confines relative paths to workspace root', () => {
  const inside = resolveContainedPath('README.md');
  assert.ok(inside.endsWith('README.md'));
  assert.throws(() => resolveContainedPath('../../etc/passwd'), /escapes workspace root/i);
});

test('Express API server routes enforce health, security headers, JSON errors, and input validation', async (t) => {
  const { app } = await createApp({ apiOnly: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. Health & baseline security headers
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(healthRes.headers.get('x-powered-by'), null);
  const healthJson = (await healthRes.json()) as { ok: boolean; version: string };
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.version, '1.0.0');

  // 2. Malformed JSON returns structured 400 JSON instead of HTML stack trace
  const badJsonRes = await fetch(`${baseUrl}/api/rat/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"argv": [',
  });
  assert.equal(badJsonRes.status, 400);
  const badJsonBody = (await badJsonRes.json()) as { ok: boolean; error: string };
  assert.equal(badJsonBody.ok, false);
  assert.match(badJsonBody.error, /invalid json/i);

  // 3. Disallowed CLI command rejected with 400
  const execRes = await fetch(`${baseUrl}/api/rat/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ argv: ['sh', '-c', 'echo pwned'] }),
  });
  assert.equal(execRes.status, 400);
  const execBody = (await execRes.json()) as {
    ok: boolean;
    exit_code: number;
    data: { error: string };
  };
  assert.equal(execBody.ok, false);
  assert.equal(execBody.exit_code, 2);
  assert.match(execBody.data.error, /allowlist/i);

  // 4. rat-core run validation rejects empty prompt and unknown agent
  const runBadRes = await fetch(`${baseUrl}/api/rat-core/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'test', agent: 'not-allowed' }),
  });
  assert.equal(runBadRes.status, 400);

  // 5. rat-core raw rejects unsafe taskId traversal
  const rawBadRes = await fetch(`${baseUrl}/api/rat-core/raw?taskId=../secret`);
  assert.equal(rawBadRes.status, 400);

  // 6. Workspace endpoints validate reads & reject malformed writes
  const wsGet = await fetch(`${baseUrl}/api/workspace`);
  assert.equal(wsGet.status, 200);
  const wsJson = (await wsGet.json()) as { ok: boolean; storage: string };
  assert.equal(wsJson.ok, true);
  assert.equal(wsJson.storage, 'local-file');

  const wsPutBad = await fetch(`${baseUrl}/api/workspace`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projects: 'not-an-array' }),
  });
  assert.equal(wsPutBad.status, 400);

  // 7. Split AI routes validate required inputs cleanly
  const askEmpty = await fetch(`${baseUrl}/api/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: '   ', passages: [] }),
  });
  assert.equal(askEmpty.status, 400);

  const askNoPassages = await fetch(`${baseUrl}/api/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'What is in the doc?', passages: [] }),
  });
  assert.equal(askNoPassages.status, 200);
  const askNoPassagesBody = (await askNoPassages.json()) as { found: boolean };
  assert.equal(askNoPassagesBody.found, false);

  const translateEmpty = await fetch(`${baseUrl}/api/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   ' }),
  });
  assert.equal(translateEmpty.status, 400);

  const chatEmpty = await fetch(`${baseUrl}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [] }),
  });
  assert.equal(chatEmpty.status, 400);

  // 8. rat-core undo rejects empty and oversized (>512KB) patches
  const undoEmpty = await fetch(`${baseUrl}/api/rat-core/undo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ patch: '   ' }),
  });
  assert.equal(undoEmpty.status, 400);

  const undoOversized = await fetch(`${baseUrl}/api/rat-core/undo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ patch: 'a'.repeat(513 * 1024) }),
  });
  assert.equal(undoOversized.status, 413);
});

test('Stubs Mode serves chat SSE, single/race runs, Q&A, translation, and status with zero paid API', async (t) => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevApiKey = process.env.API_KEY;
  const prevStubEnv = process.env.RAT_STUB_MODE;
  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  delete process.env.RAT_STUB_MODE;

  const { app } = await createApp({ apiOnly: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const initialStubState = (await (await fetch(`${baseUrl}/api/stub-mode`)).json()) as {
    enabled: boolean;
  };

  t.after(async () => {
    await fetch(`${baseUrl}/api/stub-mode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: initialStubState.enabled }),
    }).catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    if (prevApiKey !== undefined) process.env.API_KEY = prevApiKey;
    if (prevStubEnv !== undefined) process.env.RAT_STUB_MODE = prevStubEnv;
  });

  // Enable Stubs Mode via API
  const enableRes = await fetch(`${baseUrl}/api/stub-mode`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(enableRes.status, 200);
  const enableBody = (await enableRes.json()) as { ok: boolean; enabled: boolean };
  assert.equal(enableBody.ok, true);
  assert.equal(enableBody.enabled, true);

  // Health & core status report stub mode active
  const health = (await (await fetch(`${baseUrl}/api/health`)).json()) as { stubMode: boolean };
  assert.equal(health.stubMode, true);

  const status = (await (await fetch(`${baseUrl}/api/rat-core/status`)).json()) as {
    available: boolean;
    stub_mode: boolean;
    runtimes: Array<{ name: string; healthy: boolean }>;
  };
  assert.equal(status.available, true);
  assert.equal(status.stub_mode, true);
  assert.ok(status.runtimes.length >= 2);
  assert.ok(status.runtimes.every((r) => r.healthy));

  // Streaming chat SSE works without GEMINI_API_KEY
  const chatRes = await fetch(`${baseUrl}/api/chat/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'draft a plan for auth', mode: 'plan' }),
  });
  assert.equal(chatRes.status, 200);
  const chatSse = await chatRes.text();
  assert.match(chatSse, /"type":"delta"/);
  assert.match(chatSse, /"type":"done"/);
  assert.match(chatSse, /stub\/rat-local/);

  // Parallel race run returns multiple candidates + winner with 0 tokens
  const raceRes = await fetch(`${baseUrl}/api/rat-core/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: 'refactor parser',
      raceAgents: ['agy-claude', 'ollama'],
      mode: 'build',
    }),
  });
  assert.equal(raceRes.status, 200);
  const raceBody = (await raceRes.json()) as {
    ok: boolean;
    mode: string;
    candidates: Array<{ agent: string; tokens: number; diff: string }>;
    winner: { agent: string; is_winner: boolean };
  };
  assert.equal(raceBody.ok, true);
  assert.equal(raceBody.mode, 'race');
  assert.equal(raceBody.candidates.length, 2);
  assert.equal(raceBody.winner.is_winner, true);
  assert.equal(raceBody.candidates[0].tokens, 0);
  assert.match(raceBody.candidates[0].diff, /diff --git/);

  // Grounded Q&A & Translate return stub responses cleanly
  const askRes = await fetch(`${baseUrl}/api/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: 'How does cache work?',
      passages: [{ docName: 'spec.pdf', pageNumber: 2, text: 'The cache stores tokens locally.' }],
    }),
  });
  assert.equal(askRes.status, 200);
  const askBody = (await askRes.json()) as { found: boolean; source: string };
  assert.equal(askBody.found, true);
  assert.equal(askBody.source, 'stub');

  const trRes = await fetch(`${baseUrl}/api/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Local workspace test', direction: 'en-vi' }),
  });
  assert.equal(trRes.status, 200);
  const trBody = (await trRes.json()) as { source: string; translatedText: string };
  assert.equal(trBody.source, 'stub');
  assert.match(trBody.translatedText, /Local workspace test/);
});

test('Web Desk execution bridge delegates to the shared application entry point', () => {
  const jsonScript = buildRatCoreRunScript(false);
  const streamScript = buildRatCoreRunScript(true);
  assert.match(jsonScript, /from rat\.application import main/);
  assert.match(streamScript, /RAT_EMIT_EVENTS/);
  assert.doesNotMatch(jsonScript, /WakeupEngine|execute_once|ThreadPoolExecutor/);
  assert.doesNotMatch(streamScript, /WakeupEngine|execute_once|ThreadPoolExecutor/);
});
