import test from 'node:test';
import assert from 'node:assert/strict';
import { formatApiError, isRateLimitError } from './gemini.ts';

test('a number that merely contains 429 or 403 is not a rate limit or a rejected key', () => {
  const tooBig = new Error('400 INVALID_ARGUMENT: input has 1429384 tokens, the limit is 1048576');
  assert.equal(formatApiError(tooBig).status, 500);
  assert.equal(isRateLimitError(tooBig), false);
  const notFound = new Error('404 NOT_FOUND: model missing (request id 4031)');
  assert.equal(formatApiError(notFound).status, 500);
});

test('real 429 and 403 errors are still recognised, by status or by message', () => {
  assert.equal(formatApiError(new Error('got status 429 Too Many Requests')).status, 429);
  assert.equal(formatApiError(new Error('RESOURCE_EXHAUSTED: quota')).status, 429);
  assert.equal(formatApiError(new Error('[403] PERMISSION_DENIED')).status, 403);
  const withStatus = Object.assign(new Error('quota 1429 used'), { status: 429 });
  assert.equal(isRateLimitError(withStatus), true);
  const notLimited = Object.assign(new Error('RESOURCE 429'), { status: 400 });
  assert.equal(isRateLimitError(notLimited), false);
});
