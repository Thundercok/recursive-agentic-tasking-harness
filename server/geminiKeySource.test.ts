import test from 'node:test';
import assert from 'node:assert/strict';
import { formatApiError, geminiKeySource } from './gemini.ts';

// The Web Desk also takes a key from API_KEY, a name many other tools use. A stray API_KEY made the desk
// send chat to Gemini, and the rejection then told the user to check GEMINI_API_KEY, which they never set.
test('a rejected key names the variable it came from', (t) => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevApi = process.env.API_KEY;
  t.after(() => {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    if (prevApi === undefined) delete process.env.API_KEY;
    else process.env.API_KEY = prevApi;
  });
  const rejected = Object.assign(new Error('{"error":{"message":"API key not valid.","status":"INVALID_ARGUMENT"}}'), { status: 400 });

  delete process.env.GEMINI_API_KEY;
  process.env.API_KEY = 'sk-from-another-tool';
  assert.equal(geminiKeySource(), 'API_KEY');
  assert.match(formatApiError(rejected).message, /from API_KEY/);

  process.env.GEMINI_API_KEY = 'AQ.real';
  assert.equal(geminiKeySource(), 'GEMINI_API_KEY');
  assert.match(formatApiError(rejected).message, /GEMINI_API_KEY/);
  assert.doesNotMatch(formatApiError(rejected).message, /from API_KEY/);

  delete process.env.GEMINI_API_KEY;
  delete process.env.API_KEY;
  assert.equal(geminiKeySource(), null);
});
