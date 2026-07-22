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
