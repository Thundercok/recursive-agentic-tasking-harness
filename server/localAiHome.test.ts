import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

// A mistyped RAT_AGENTP_HOME made every local Q&A and translation fail with "spawn python3 ENOENT",
// which reads as "python3 is missing" while the folder was the problem.
const missing = path.join(os.tmpdir(), 'no-such-agent-p-home-for-rat');
process.env.RAT_AGENTP_HOME = missing;
delete process.env.RAT_AGENTP_PYTHON_BIN;

test('a RAT_AGENTP_HOME that does not exist is named, not reported as a missing python3', async () => {
  const { createLocalPythonAiHelpers } = await import('./localPythonAi.ts');
  const { tryLocalPythonAsk, tryLocalPythonTranslate } = createLocalPythonAiHelpers('python3');
  const ask = await tryLocalPythonAsk('q', [{ docId: 'd', docName: 'a', pageNumber: 1, text: 't' }]);
  const tr = await tryLocalPythonTranslate('hello', 'en-vi');
  for (const r of [ask, tr]) {
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.reason : '', /RAT_AGENTP_HOME/);
    assert.ok(!r.ok && r.reason.includes(missing));
  }
});

test('an Agent-P Python that does not exist is named with the setting that picks it', async () => {
  process.env.RAT_AGENTP_HOME = os.tmpdir();
  const { createLocalPythonAiHelpers } = await import('./localPythonAi.ts');
  const { tryLocalPythonTranslate } = createLocalPythonAiHelpers('/no/such/python3');
  const r = await tryLocalPythonTranslate('hello', 'en-vi');
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.reason : '', /\/no\/such\/python3.*RAT_AGENTP_PYTHON_BIN/);
});
