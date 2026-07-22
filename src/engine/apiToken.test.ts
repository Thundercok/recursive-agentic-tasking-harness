import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenFromHash } from './apiToken.ts';

test('token is read from the URL hash', () => {
  assert.equal(tokenFromHash('#token=abc'), 'abc');
  assert.equal(tokenFromHash('#x=1&token=a%2Bb'), 'a+b');
  assert.equal(tokenFromHash('#other'), '');
  assert.equal(tokenFromHash(''), '');
});
