import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSlashCommand } from './turnExecutionHelpers.ts';

const known = ['/build', '/plan', '/race', '/raw', '/rat', '/note', '/notes', '/docs'];

test('a message about /node is held once as a possible typo, and Enter again sends it', () => {
  const msg = '/node crashes on start, why?';
  assert.deepEqual(checkSlashCommand(msg, known, []), { kind: 'typo', suggestion: '/note' });
  assert.equal(checkSlashCommand(msg, known, [], msg), null);
  // A different draft is checked again.
  assert.deepEqual(checkSlashCommand('/plann x', known, [], msg), { kind: 'typo', suggestion: '/plan' });
});
