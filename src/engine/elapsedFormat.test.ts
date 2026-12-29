import test from 'node:test';
import assert from 'node:assert/strict';
import { formatElapsedSeconds } from './raceProgress.ts';

test('a multi-minute race shows minutes, not "312.4s"', () => {
  assert.equal(formatElapsedSeconds(0, 312_400), '5m 12s');
  assert.equal(formatElapsedSeconds(0, 3_725_000), '1h 2m 5s');
  assert.equal(formatElapsedSeconds(0, 59_900), '59.9s');
});
