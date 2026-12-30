import assert from 'node:assert/strict';
import test from 'node:test';
import { FIRST_TASKS } from './firstTask';

test('the first suggested task only reads, so trying it can break nothing', () => {
  assert.equal(FIRST_TASKS[0].mode, 'ask');
  for (const t of FIRST_TASKS) assert.ok(t.label && t.note && t.prompt.length > 20);
});

test('first task entries have unique ids and valid modes', () => {
  assert.equal(new Set(FIRST_TASKS.map((t) => t.id)).size, FIRST_TASKS.length);
  for (const t of FIRST_TASKS) {
    assert.ok(t.id.trim().length > 0);
    assert.ok(t.mode === 'ask' || t.mode === 'build' || t.mode === 'plan');
  }
});
