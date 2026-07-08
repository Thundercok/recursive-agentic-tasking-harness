import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { resolveContainedPath } from './env.ts';
import { parseAgentPCoreRunBody, sanitizeArgv } from './agentPCoreExecutors.ts';

test('sanitizeArgv enforces CLI allowlist, length bounds, and ask-file containment', () => {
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
  assert.equal(sanitizeArgv(['ask-file', '../../etc/passwd']).ok, false);
  assert.equal(sanitizeArgv(['ask-file', '/etc/passwd']).ok, false);

  const safeAskFile = sanitizeArgv(['ask-file', 'README.md']);
  assert.equal(safeAskFile.ok, true);
});

test('parseAgentPCoreRunBody validates agents, race lanes, model slugs, effort, and mode', () => {
  assert.equal(parseAgentPCoreRunBody({}).ok, false);
  assert.equal(parseAgentPCoreRunBody({ prompt: '   ' }).ok, false);
  assert.equal(parseAgentPCoreRunBody({ prompt: 'fix bug', agent: 'evil-shell' }).ok, false);
  assert.equal(
    parseAgentPCoreRunBody({ prompt: 'fix bug', raceAgents: ['claude', 'unknown-agent'] }).ok,
    false
  );

  const parsed = parseAgentPCoreRunBody({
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

  // Unsafe model slug is dropped cleanly rather than passed to subprocesses
  const badModel = parseAgentPCoreRunBody({
    prompt: 'check',
    model: 'bad; rm -rf /',
    effort: 'invalid',
    mode: 'invalid',
  });
  assert.equal(badModel.ok, true);
  if (badModel.ok) {
    assert.equal(badModel.model, null);
    assert.equal(badModel.effort, 'medium');
    assert.equal(badModel.mode, 'build');
  }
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
  const badJsonRes = await fetch(`${baseUrl}/api/agent-p/exec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"argv": [',
  });
  assert.equal(badJsonRes.status, 400);
  const badJsonBody = (await badJsonRes.json()) as { ok: boolean; error: string };
  assert.equal(badJsonBody.ok, false);
  assert.match(badJsonBody.error, /invalid json/i);

  // 3. Disallowed CLI command rejected with 400
  const execRes = await fetch(`${baseUrl}/api/agent-p/exec`, {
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

  // 4. agent-p-core run validation rejects empty prompt and unknown agent
  const runBadRes = await fetch(`${baseUrl}/api/agent-p-core/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'test', agent: 'not-allowed' }),
  });
  assert.equal(runBadRes.status, 400);

  // 5. agent-p-core raw rejects unsafe taskId traversal
  const rawBadRes = await fetch(`${baseUrl}/api/agent-p-core/raw?taskId=../secret`);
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

  // 8. agent-p-core undo rejects empty and oversized (>512KB) patches
  const undoEmpty = await fetch(`${baseUrl}/api/agent-p-core/undo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ patch: '   ' }),
  });
  assert.equal(undoEmpty.status, 400);

  const undoOversized = await fetch(`${baseUrl}/api/agent-p-core/undo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ patch: 'a'.repeat(513 * 1024) }),
  });
  assert.equal(undoOversized.status, 413);
});
