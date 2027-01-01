import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createRatCoreExecutors, detectPythonRunner, hasRatCorePackage, registerRatCoreRoutes } from './ratCoreBridge.ts';

test('/api/rat-core/models?agent=all lists the models of every agent the picker offers', async (t) => {
  const runner = detectPythonRunner();
  if (!runner) return t.skip('no Python here');
  const app = express();
  registerRatCoreRoutes(app, runner, createRatCoreExecutors(runner, hasRatCorePackage()));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat-core/models?agent=all`);
  const data = (await res.json()) as { groups: Array<{ agent: string; models: Array<{ slug: string }> }> };
  assert.deepEqual(data.groups.map((g) => g.agent), ['claude', 'codex', 'agy-gemini', 'agy-claude', 'agy-orch', 'ollama', 'agy-cheap', 'gemini']);
  for (const g of data.groups) assert.equal(g.models[0].slug, 'default');
  assert.ok(data.groups[0].models.some((m) => m.slug === 'opus'));
});
