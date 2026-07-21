import test from 'node:test';
import assert from 'node:assert/strict';
import { createRatCoreExecutors } from './ratCoreExecutors.ts';

const ex = createRatCoreExecutors({ bin: 'python3', baseArgs: [], label: 'x' }, true);

test('stream: a last line that is a bare number or a list is not taken as the result', async () => {
  for (const line of ['print(42)', 'print("[1, 2]")', 'print("null")']) {
    const r = await ex.runRatCorePythonStream(line, {}, () => {}, 10_000);
    assert.equal(r.ok, false, line);
  }
});

test('stream: a JSON object last line is still the result', async () => {
  const r = await ex.runRatCorePythonStream<{ ok: boolean }>('print(\'{"ok": true}\')', {}, () => {}, 10_000);
  assert.deepEqual(r.ok && r.data, { ok: true });
});
