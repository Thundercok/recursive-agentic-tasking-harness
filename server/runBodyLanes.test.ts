import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRatCoreRunBody } from './ratCoreExecutors.ts';

// rat races only with two or more lanes; with one race lane and no agent the run was routed
// automatically, so "race on gemini" could run on claude.
test('a race with a single lane runs on that lane', () => {
  const r = parseRatCoreRunBody({ prompt: 'fix it', raceAgents: ['gemini'] });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.pinnedAgent, 'gemini');
    assert.deepEqual(r.raceAgents, []);
  }
  const same = parseRatCoreRunBody({ prompt: 'fix it', agent: 'gemini', raceAgents: ['gemini'] });
  assert.equal(same.ok && same.pinnedAgent, 'gemini');
  const clash = parseRatCoreRunBody({ prompt: 'fix it', agent: 'claude', raceAgents: ['gemini'] });
  assert.equal(clash.ok, false);
  if (!clash.ok) assert.match(clash.error, /claude.*gemini|gemini.*claude/);
  const race = parseRatCoreRunBody({ prompt: 'fix it', raceAgents: ['gemini', 'claude'] });
  assert.equal(race.ok && race.raceAgents.length, 2);
});
