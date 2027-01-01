import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentLine } from './agentLine';

test('an agent is shown by name and what it is doing', () => {
  assert.equal(agentLine({ agentName: 'john', agentActivity: 'handling the UI' }), 'john: handling the UI');
  assert.equal(agentLine({ agentName: 'mia', agentActivity: 'fixing the failing tests' }), 'mia: fixing the failing tests');
});

test('idle is said, and a title that already has the line is kept', () => {
  assert.equal(agentLine({ agentName: 'ada', agentActivity: 'idle' }), 'ada: idle');
  assert.equal(agentLine({ agentName: 'john', title: 'john: handling the UI' }), 'john: handling the UI');
});

test('without a name the chat title is used', () => {
  assert.equal(agentLine({ title: '↳ read the pages' }), 'read the pages');
});
