import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTokensCompact } from './ratCoreNormalizers.ts';

test('a 1M-token context limit reads "1M", not "1000k"', () => {
  assert.equal(formatTokensCompact(1_000_000), '1M');
  assert.equal(formatTokensCompact(1_500_000), '1.5M');
  assert.equal(formatTokensCompact(999_600), '1M');
});

test('999.6 tokens round up to "1.0k", not "1000"', () => {
  assert.equal(formatTokensCompact(999.6), '1.0k');
  assert.equal(formatTokensCompact(12_345), '12k');
  assert.equal(formatTokensCompact(512), '512');
});
