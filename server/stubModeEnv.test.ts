import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { registerStubModeRoutes, stubModeEnvProblem } from './stubMode.ts';

// RAT_STUB_MODE=enabled (or any word it does not know) was ignored without a word: the user expected
// simulated replies and the desk ran real agents, spending quota.
test('a RAT_STUB_MODE value the desk does not understand is reported', async (t) => {
  const prev = process.env.RAT_STUB_MODE;
  t.after(() => {
    if (prev === undefined) delete process.env.RAT_STUB_MODE;
    else process.env.RAT_STUB_MODE = prev;
  });
  process.env.RAT_STUB_MODE = 'enabled';
  assert.match(stubModeEnvProblem() ?? '', /RAT_STUB_MODE="enabled".*1 or 0/);

  const app = express();
  registerStubModeRoutes(app);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const body = (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/stub-mode`)).json()) as {
    enabled: boolean;
    envProblem?: string;
  };
  assert.equal(body.enabled, false);
  assert.match(body.envProblem ?? '', /RAT_STUB_MODE/);

  for (const ok of ['1', 'off', '', ' TRUE ']) {
    process.env.RAT_STUB_MODE = ok;
    assert.equal(stubModeEnvProblem(), null, ok);
  }
});
