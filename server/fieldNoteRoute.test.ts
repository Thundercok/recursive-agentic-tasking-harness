import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { registerArtifactRoutes } from './artifactRoutes.ts';

test('/api/rat/field-note reads nothing outside a project it knows', async (t) => {
  const app = express();
  registerArtifactRoutes(app);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const get = async (query: string) =>
    (await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rat/field-note?${query}`)).json()) as { docstring: string; outline: unknown[]; commits: unknown[] };
  for (const query of ['project=no-such-project&kind=project', 'project=no-such-project&kind=file&path=/etc/hosts', 'kind=file&path=../../../etc/hosts']) {
    const got = await get(query);
    assert.deepEqual([got.docstring, got.outline, got.commits], ['', [], []], query);
  }
});
