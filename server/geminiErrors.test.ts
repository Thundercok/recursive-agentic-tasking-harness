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

// What @google/genai throws for a wrong key: an ApiError with status 400 whose message is the JSON
// body. It came back as a 500 "Model request failed: {"error":{...}}" instead of "key rejected".
function apiError(status: number, body: unknown): Error {
  return Object.assign(new Error(JSON.stringify(body)), { name: 'ApiError', status });
}

test('a rejected API key (400 API_KEY_INVALID) is reported as a key problem, not a 500', () => {
  const err = apiError(400, {
    error: {
      code: 400,
      message: 'API key not valid. Please pass a valid API key.',
      status: 'INVALID_ARGUMENT',
      details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }],
    },
  });
  const f = formatApiError(err);
  assert.equal(f.status, 403);
  assert.match(f.message, /key was rejected/i);
});

test('other API errors show the API\'s own message, not its JSON body', () => {
  const f = formatApiError(
    apiError(404, { error: { code: 404, message: 'models/gemini-x is not found for API version v1beta', status: 'NOT_FOUND' } })
  );
  assert.equal(f.message, 'Model request failed: models/gemini-x is not found for API version v1beta (NOT_FOUND)');
});
