import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR, webStateFile } from './env.ts';
import { recordPrepaidUsage } from './localStore.ts';

// `bun run test` used to bill the user's real prepaid meter (.rat_prepaid_quota.json) and reset
// their stub-mode switch, because routes under test wrote the checkout's own state files.
test('under the test runner, Web Desk state files live outside the checkout', () => {
  for (const name of ['.rat_prepaid_quota.json', '.rat_stub_mode.json', '.rat_workspace.json', '.rat_diet_stats.json']) {
    const p = webStateFile(name);
    assert.equal(path.basename(p), name);
    assert.ok(!p.startsWith(ROOT_DIR + path.sep), `${p} is inside the checkout`);
  }
});

test('recording usage in a test leaves the real prepaid meter alone', () => {
  const real = path.join(ROOT_DIR, '.rat_prepaid_quota.json');
  const before = fs.existsSync(real) ? fs.readFileSync(real, 'utf8') : null;
  recordPrepaidUsage('chat', 5, 'test-model');
  const after = fs.existsSync(real) ? fs.readFileSync(real, 'utf8') : null;
  assert.equal(after, before);
});
