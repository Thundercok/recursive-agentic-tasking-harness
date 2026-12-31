import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { trimResultMessage } from './trimMessage.ts';

test('a trim that dropped tokens says how many', () => {
  assert.equal(trimResultMessage({ saved: 1200, tokens_before: 1600 }), 'Trimmed 1200 tokens.');
});

test('a trim that changed nothing says the chat was left as it was, not that it was cleaned', () => {
  const msg = trimResultMessage({ saved: 0, tokens_before: 4 });
  assert.match(msg, /Nothing to trim/);
  assert.match(msg, /~4 tokens/);
  assert.doesNotMatch(msg, /clean/i);
});

test('the slash command uses it', () => {
  const hook = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'hooks', 'useWorkspaceSlashAndActions.ts'), 'utf8');
  assert.match(hook, /trimResultMessage\(data\)/);
  assert.doesNotMatch(hook, /Chat already clean/);
});
