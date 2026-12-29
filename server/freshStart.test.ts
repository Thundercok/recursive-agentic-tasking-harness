import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readFreshSince } from './localStore.ts';

test('the fresh start is read from RAT state, and is 0 when there was none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-fresh-'));
  try {
    assert.equal(readFreshSince({ RAT_STATE_DIR: dir }), 0);
    fs.writeFileSync(path.join(dir, 'started.json'), '{"since": 1798563273.5}');
    assert.equal(readFreshSince({ RAT_STATE_DIR: dir }), 1798563273500);
    fs.writeFileSync(path.join(dir, 'started.json'), 'not json');
    assert.equal(readFreshSince({ RAT_STATE_DIR: dir }), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
