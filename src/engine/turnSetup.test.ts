import assert from 'node:assert/strict';
import test from 'node:test';
import { agentName, describeSetup, modeAfterSend } from './turnSetup.ts';

test('the agent, model and effort read as one line', () => {
  assert.equal(
    describeSetup({ agent: 'claude', model: 'sonnet', mode: 'build', effort: 'high' }).agent,
    'Claude · sonnet · high effort'
  );
  assert.equal(
    describeSetup({ agent: null, model: null, mode: 'build', effort: 'auto' }).agent,
    'RAT auto-routes · auto effort'
  );
  assert.equal(describeSetup({ agent: 'auto', model: 'default', mode: 'ask', effort: 'low' }).agent, 'RAT auto-routes · low effort');
});

test('each mode says what it may do to the files', () => {
  const allows = (mode: string) => describeSetup({ agent: 'claude', model: '', mode, effort: 'low' }).allows;
  assert.equal(allows('build'), 'can edit files');
  assert.equal(allows('auto'), 'RAT picks per message');
  for (const mode of ['plan', 'architect', 'ask']) assert.equal(allows(mode), 'read-only, this message');
});

test('a read-only mode is for one message: the answer to a plan may carry it out', () => {
  for (const mode of ['plan', 'architect', 'ask'] as const) assert.equal(modeAfterSend(mode), 'build');
  assert.equal(modeAfterSend('build'), 'build');
});

test('agents go by the name people know', () => {
  assert.deepEqual(['claude_code', 'ollama', 'agy-gemini', 'agy-orch', 'codex'].map(agentName), [
    'Claude', 'Ollama', 'Gemini (Antigravity)', 'RAT router', 'Codex CLI',
  ]);
});
