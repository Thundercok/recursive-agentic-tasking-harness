import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scoreFuzzyMatch } from './commandPalette.ts';

describe('command palette search in Vietnamese', () => {
  it('"du an" finds "Dự án thanh toán"', () => {
    assert.ok(scoreFuzzyMatch('du an', 'Dự án thanh toán') >= 800);
  });

  it('typed NFC text matches an NFD (macOS) title', () => {
    assert.ok(scoreFuzzyMatch('dự án', 'Dự án thanh toán'.normalize('NFD')) >= 800);
  });

  it('a non-match is still -1', () => {
    assert.equal(scoreFuzzyMatch('xyz', 'Dự án thanh toán'), -1);
  });
});
