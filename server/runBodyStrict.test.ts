import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRatCoreRunBody } from './ratCoreExecutors.ts';

// A typo in effort or model used to run anyway, at medium effort on the lane's default model,
// and a race given as a string ran as one auto-routed agent: the caller never learnt either.

test('an unknown effort is refused instead of running at medium', () => {
  const r = parseRatCoreRunBody({ prompt: 'fix it', effort: 'maximum' });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : '', /"maximum".*low, medium, high, xhigh, max/);
  const ok = parseRatCoreRunBody({ prompt: 'fix it', effort: ' Max ' });
  assert.equal(ok.ok && ok.effort, 'max');
  const none = parseRatCoreRunBody({ prompt: 'fix it' });
  assert.equal(none.ok && none.effort, 'medium');
});

test('a model name that cannot be passed on is refused instead of running on the default model', () => {
  const r = parseRatCoreRunBody({ prompt: 'fix it', model: 'claude opus' });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : '', /"claude opus"/);
  const ok = parseRatCoreRunBody({ prompt: 'fix it', model: 'claude-opus-5-5-high' });
  assert.equal(ok.ok && ok.model, 'claude-opus-5-5-high');
  const blank = parseRatCoreRunBody({ prompt: 'fix it', model: '' });
  assert.equal(blank.ok && blank.model, null);
});

test('raceAgents that is not a list of lane names is refused instead of auto-routing one run', () => {
  const asString = parseRatCoreRunBody({ prompt: 'fix it', raceAgents: 'claude,gemini' });
  assert.equal(asString.ok, false);
  assert.match(!asString.ok ? asString.error : '', /raceAgents/);
  const mixed = parseRatCoreRunBody({ prompt: 'fix it', raceAgents: ['claude', 7, 'gemini'] });
  assert.equal(mixed.ok, false);
  const absent = parseRatCoreRunBody({ prompt: 'fix it', raceAgents: null });
  assert.equal(absent.ok, true);
});
