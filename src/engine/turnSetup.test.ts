import assert from 'node:assert/strict';
import test from 'node:test';
import { agentName, describeSetup } from './turnSetup.ts';

test('the agent, model and effort read as one line', () => {
  assert.equal(
    describeSetup({ agent: 'claude', model: 'sonnet', mode: 'build', effort: 'high' }).agent,
    'claude · sonnet · high effort'
  );
  assert.equal(
    describeSetup({ agent: null, model: null, mode: 'build', effort: 'auto' }).agent,
    'RAT picks the agent · auto effort'
  );
  assert.equal(describeSetup({ agent: 'auto', model: 'default', mode: 'ask', effort: 'low' }).agent, 'RAT picks the agent · low effort');
});

test('each mode says what it may do to the files', () => {
  const allows = (mode: string) => describeSetup({ agent: 'claude', model: '', mode, effort: 'low' }).allows;
  assert.equal(allows('build'), 'can edit files');
  assert.equal(allows('auto'), 'RAT picks per message');
  for (const mode of ['plan', 'architect', 'ask']) assert.equal(allows(mode), 'read-only');
});

test('agents go by the name people know', () => {
  assert.deepEqual(['claude_code', 'ollama', 'agy-gemini'].map(agentName), ['Claude', 'Ollama', 'agy-gemini']);
});
