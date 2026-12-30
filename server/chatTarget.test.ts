import assert from 'node:assert/strict';
import test from 'node:test';
import { chatTarget } from './ratCoreExecutionRoutes.ts';

test('/trim and /handoff need the chat they act on', () => {
  assert.deepEqual(chatTarget({ project: 'app', chatId: 'c-1' }), { project: 'app', chatId: 'c-1' });
  assert.equal(chatTarget({}), undefined);
  assert.equal(chatTarget({ project: 'app' }), undefined);
  assert.equal(chatTarget({ project: 'app', chatId: '../../x' }), undefined);
  assert.equal(chatTarget(null), undefined);
});
