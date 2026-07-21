import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRatCoreRunResponse } from './ratCoreNormalizers.ts';

test('a run answered with an HTML error page names the HTTP status instead of "no response received"', () => {
  const r = normalizeRatCoreRunResponse(null, { httpStatus: 502 });
  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', /HTTP 502/);
});

test('a run stream that ends without a result says the run was cut off', () => {
  const r = normalizeRatCoreRunResponse(null, { httpStatus: 200, streamed: true });
  assert.match(r.reason ?? '', /ended before rat sent a result/);
});

test('a normal result is unchanged', () => {
  assert.equal(normalizeRatCoreRunResponse({ ok: true, available: true, mode: 'single' }, { httpStatus: 200 }).ok, true);
  assert.equal(normalizeRatCoreRunResponse(null).reason, 'no response received');
});
