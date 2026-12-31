import test from 'node:test';
import assert from 'node:assert/strict';
import { createRatCoreExecutors } from './ratCoreExecutors.ts';

const ex = createRatCoreExecutors({ bin: 'python3', baseArgs: [], label: 'x' }, true);

test('output past the 2 MB cap still ends in the final JSON line', async () => {
  const script = [
    'import json, sys',
    'for i in range(400000): print(i)',
    'print(json.dumps({"ok": True, "answer": "final"}))',
  ].join('\n');
  const r = await ex.runRatCorePython<{ ok: boolean; answer?: string }>(script, {}, 30_000);
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && r.data, { ok: true, answer: 'final' });
});

test('a last line that is a bare number is not taken as the result', async () => {
  const r = await ex.runRatCorePython('print(42)', {}, 10_000);
  assert.equal(r.ok, false);
});

test('a long traceback reports its last line, not one cut from the middle', async () => {
  const script = [
    'import sys',
    'for i in range(5000): print("noise line %d" % i, file=sys.stderr)',
    'print("RuntimeError: the real cause", file=sys.stderr)',
    'sys.exit(1)',
  ].join('\n');
  const r = await ex.runRatCorePython(script, {}, 10_000);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, 'RuntimeError: the real cause');
});

test('a final line past the 4 MB cap says why it cannot be read, as the Desk worker does', async () => {
  const script = 'import json; print(json.dumps({"blob": "x" * (5 * 1024 * 1024)}))';
  const r = await ex.runRatCorePython(script, {}, 30_000);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.reason : '', /over 4 MB/);
});
