import test from 'node:test';
import assert from 'node:assert/strict';
import { apiTokenFromEnv, presentedToken, tokenMatches } from './apiToken.ts';

test('token comes from RAT_API_TOKEN, trimmed; empty means no check', () => {
  assert.equal(apiTokenFromEnv({ RAT_API_TOKEN: '  s3cret ' }), 's3cret');
  assert.equal(apiTokenFromEnv({}), '');
});

test('token is read from Bearer or X-RAT-Token', () => {
  assert.equal(presentedToken({ authorization: 'Bearer abc' }), 'abc');
  assert.equal(presentedToken({ authorization: 'bearer abc' }), 'abc');
  assert.equal(presentedToken({ 'x-rat-token': 'xyz' }), 'xyz');
  assert.equal(presentedToken({ authorization: 'Basic abc' }), '');
  assert.equal(presentedToken({}), '');
});

test('match is exact and refuses empty or different-length tokens', () => {
  assert.equal(tokenMatches('abc', 'abc'), true);
  assert.equal(tokenMatches('abd', 'abc'), false);
  assert.equal(tokenMatches('ab', 'abc'), false);
  assert.equal(tokenMatches(undefined, 'abc'), false);
  assert.equal(tokenMatches('', 'abc'), false);
});

test('start-up notice warns off loopback without a token, and says how to open the desk with one', async () => {
  const { exposureNotice } = await import('./apiToken.ts');
  assert.equal(exposureNotice('127.0.0.1', '', 'http://127.0.0.1:3000'), '');
  assert.equal(exposureNotice('::1', '', 'http://[::1]:3000'), '');
  assert.match(exposureNotice('0.0.0.0', '', 'http://0.0.0.0:3000'), /^warning: HOST=0\.0\.0\.0 with no RAT_API_TOKEN/);
  const on = exposureNotice('0.0.0.0', 's3cret', 'http://0.0.0.0:3000');
  assert.match(on, /#token=<RAT_API_TOKEN>/);
  assert.ok(!on.includes('s3cret'));
});

test('the server refuses to start off loopback with no token, unless RAT_ALLOW_NO_TOKEN=1', async () => {
  const { openBindRefusal } = await import('./apiToken.ts');
  assert.equal(openBindRefusal('127.0.0.1', '', {}), null);
  assert.equal(openBindRefusal('::1', '', {}), null);
  assert.equal(openBindRefusal('0.0.0.0', 's3cret', {}), null);
  const refused = openBindRefusal('0.0.0.0', '', {});
  assert.match(refused ?? '', /^HOST=0\.0\.0\.0 with no RAT_API_TOKEN/);
  assert.match(refused ?? '', /RAT_ALLOW_NO_TOKEN=1/);
  assert.equal(openBindRefusal('0.0.0.0', '', { RAT_ALLOW_NO_TOKEN: '1' }), null);
});
