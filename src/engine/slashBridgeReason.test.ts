import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSlashCommandWithBridge } from './slashCommands.ts';

const reason = 'The Python that runs rat (uv run) is missing the module "typer". Run "uv sync" in the checkout, then reload.';

function fakeFetch(body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
}

test('/rat doctor with a broken Python says why the server could not run it', async () => {
  const spec = await executeSlashCommandWithBridge('/rat doctor', [], [], fakeFetch({ bridgeAvailable: false, reason }));
  assert.equal(spec.exitCode, 2);
  assert.ok(spec.summary.includes('uv sync'), spec.summary);
});

test('without a reason the generic sentence stays', async () => {
  const spec = await executeSlashCommandWithBridge('/rat doctor', [], [], fakeFetch({ bridgeAvailable: false }));
  assert.match(spec.summary, /not reachable/);
});
