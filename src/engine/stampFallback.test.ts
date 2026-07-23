import test from 'node:test';
import assert from 'node:assert/strict';

test('the trace of a browser-side /rat lookup is not marked verified either', async () => {
  const { cliVerification } = await import('../hooks/turnExecutionHelpers.ts');
  assert.equal(cliVerification({ exitCode: 0, source: 'browser-fallback' }).status, 'low');
  assert.equal(cliVerification({ exitCode: 0, source: 'python-cli' }).status, 'verified');
  assert.equal(cliVerification({ exitCode: 2, source: 'python-cli' }).status, 'unverified');
});
