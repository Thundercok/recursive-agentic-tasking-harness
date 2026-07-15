import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRatCoreRunBody } from './ratCoreExecutors.ts';

test('agent "Auto" (any case) routes automatically instead of failing with 400', () => {
  for (const agent of ['Auto', 'AUTO', ' auto ']) {
    const r = parseRatCoreRunBody({ prompt: 'fix it', agent });
    assert.equal(r.ok, true, agent);
    assert.equal(r.ok && r.pinnedAgent, null);
  }
});

test('a long prompt reaches the agent whole instead of being cut at 4000 characters', () => {
  const prompt = 'x'.repeat(5000) + ' END';
  const r = parseRatCoreRunBody({ prompt });
  assert.equal(r.ok, true);
  assert.ok(r.ok && r.prompt.endsWith('END'));
});

test('a prompt past the size limit is refused with a message, not cut silently', () => {
  const r = parseRatCoreRunBody({ prompt: 'y'.repeat(200_001) });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : '', /characters/);
});
