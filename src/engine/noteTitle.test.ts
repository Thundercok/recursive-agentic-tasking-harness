import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveNoteTitle } from './noteSorting.ts';

test('saving a reply that starts with a code block does not title the note "```python"', () => {
  assert.equal(deriveNoteTitle('```python\nprint(1)\n```\nThis prints one.'), 'This prints one.');
  assert.equal(deriveNoteTitle('```bash\nls\n```'), 'ls');
});

test('Markdown marks are dropped from the title', () => {
  assert.equal(deriveNoteTitle('## **Summary** of the fix\nbody'), 'Summary of the fix');
  assert.equal(deriveNoteTitle('- `rat doctor` checks the agents'), 'rat doctor checks the agents');
  assert.equal(deriveNoteTitle('   \n\n'), 'Workspace note');
});

test('a long first line is cut on a whole character', () => {
  const t = deriveNoteTitle(`${'x'.repeat(59)}😀 tail`);
  assert.equal(Array.from(t).length, 60);
  assert.ok(t.endsWith('😀'));
});
