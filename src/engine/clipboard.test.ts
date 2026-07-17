import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFeedbackLabel, copyTextToClipboard } from './clipboard.ts';

test('a rejected clipboard write with no fallback reports failure, not "Copied"', async () => {
  const ok = await copyTextToClipboard('x', {
    clipboard: { writeText: () => Promise.reject(new Error('denied')) },
    execCopy: () => false,
  });
  assert.equal(ok, false);
  assert.equal(copyFeedbackLabel(ok ? 'copied' : 'failed'), 'Copy failed');
});

test('no Clipboard API (plain http) falls back to the legacy copy', async () => {
  let got = '';
  const ok = await copyTextToClipboard('hello', { clipboard: undefined, execCopy: (t) => ((got = t), true) });
  assert.equal(ok, true);
  assert.equal(got, 'hello');
});

test('a working clipboard reports success', async () => {
  assert.equal(await copyTextToClipboard('y', { clipboard: { writeText: async () => {} } }), true);
});
