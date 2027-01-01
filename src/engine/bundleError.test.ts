import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBundleError } from './bundleError';

test('lazy module and stylesheet errors require reload; application errors can retry', () => {
  for (const message of ['Failed to fetch dynamically imported module: /assets/ChatOrbitView-old.js', 'Importing a module script failed.', 'Loading chunk 7 failed.', 'Unable to preload CSS for /assets/old.css']) {
    assert.ok(isBundleError(message), message);
  }
  assert.equal(isBundleError('Cannot read properties of undefined'), false);
});
