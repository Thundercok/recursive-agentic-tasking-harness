import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRepoDisplayName,
  formatTokenCount,
  formatUsdCompact,
  isCompactViewport,
} from './uiDisplay';

test('formatRepoDisplayName maps internal sentinels to human labels', () => {
  assert.equal(formatRepoDisplayName('_inbox'), 'Inbox');
  assert.equal(formatRepoDisplayName('Github'), 'Projects');
  assert.equal(formatRepoDisplayName('rat'), 'rat');
});

test('formatRepoDisplayName respects custom user plate titles', () => {
  const titles = { _inbox: 'Scratchpad', Github: 'All Repos', rat: 'RAT Core' };
  assert.equal(formatRepoDisplayName('_inbox', titles), 'Scratchpad');
  assert.equal(formatRepoDisplayName('Github', titles), 'All Repos');
  assert.equal(formatRepoDisplayName('rat', titles), 'RAT Core');
  assert.equal(formatRepoDisplayName('other', titles), 'other');
});

test('formatRepoDisplayName ignores blank custom titles', () => {
  assert.equal(formatRepoDisplayName('_inbox', { _inbox: '   ' }), 'Inbox');
});

test('isCompactViewport flags mobile widths under 768px', () => {
  assert.equal(isCompactViewport(390), true);
  assert.equal(isCompactViewport(767), true);
  assert.equal(isCompactViewport(768), false);
  assert.equal(isCompactViewport(1440), false);
});

test('formatTokenCount never rounds small values down to 0k', () => {
  assert.equal(formatTokenCount(null), '');
  assert.equal(formatTokenCount(0), '');
  assert.equal(formatTokenCount(-12), '');
  assert.equal(formatTokenCount(420), '420');
  assert.equal(formatTokenCount(420, { unit: true }), '420 tok');
  assert.equal(formatTokenCount(1420), '1.4k');
  assert.equal(formatTokenCount(2000), '2k');
  assert.equal(formatTokenCount(18340), '18k');
  assert.equal(formatTokenCount(18340, { unit: true }), '18k tok');
});

test('formatUsdCompact formats micro-costs cleanly', () => {
  assert.equal(formatUsdCompact(null), '$0.00');
  assert.equal(formatUsdCompact(0), '$0.00');
  assert.equal(formatUsdCompact(0.0004), '<$0.01');
  assert.equal(formatUsdCompact(0.0234), '$0.02');
  assert.equal(formatUsdCompact(3.5), '$3.50');
});
