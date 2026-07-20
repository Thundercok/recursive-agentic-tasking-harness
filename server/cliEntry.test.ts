import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectPythonRunner } from './ratCoreExecutors.ts';

// RAT_CLI_ENTRY did something only together with RAT_PYTHON_BIN, and an entry that does not exist (or is
// outside the checkout) was dropped without a word: rat ran `-m rat` and the user never learnt why.

function checkout(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-entry-'));
  fs.mkdirSync(path.join(root, 'rat'));
  fs.writeFileSync(path.join(root, 'rat', '__main__.py'), '');
  fs.writeFileSync(path.join(root, 'my_entry.py'), '');
  return root;
}

test('RAT_CLI_ENTRY is used without RAT_PYTHON_BIN too', () => {
  const root = checkout();
  const r = detectPythonRunner({ RAT_CLI_ENTRY: 'my_entry.py' }, root);
  assert.deepEqual(r?.baseArgs, [path.join(root, 'my_entry.py')]);
  assert.equal(r?.bin, 'python3');
});

test('a RAT_CLI_ENTRY that cannot be used is reported, not dropped silently', () => {
  const root = checkout();
  for (const entry of ['no_such.py', '../outside.py']) {
    const r = detectPythonRunner({ RAT_CLI_ENTRY: entry, RAT_PYTHON_BIN: 'python3' }, root);
    assert.deepEqual(r?.baseArgs, ['-m', 'rat']);
    assert.match(r?.problem ?? '', new RegExp(`RAT_CLI_ENTRY=${entry.replace(/\./g, '\\.')}`));
  }
});
