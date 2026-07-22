import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR, webStateFile } from './env.ts';

// `bun run test` used to bill the user's real prepaid meter (.rat_prepaid_quota.json) and reset
// their stub-mode switch, because routes under test wrote the checkout's own state files.
test('under the test runner, Web Desk state files live outside the checkout', () => {
  for (const name of ['.rat_stub_mode.json', '.rat_workspace.json']) {
    const p = webStateFile(name);
    assert.equal(path.basename(p), name);
    assert.ok(!p.startsWith(ROOT_DIR + path.sep), `${p} is inside the checkout`);
  }
});

