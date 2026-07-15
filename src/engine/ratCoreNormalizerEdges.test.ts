import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeDiffStats, normalizeRatCoreStatus } from './ratCoreNormalizers.ts';

describe('computeDiffStats on real git output', () => {
  it('a file name with a space counts once (git ends its +++ line with a TAB)', () => {
    const diff = [
      'diff --git a/my notes.sql b/my notes.sql',
      'index 1111111..2222222 100644',
      '--- a/my notes.sql\t',
      '+++ b/my notes.sql\t',
      '@@ -1 +1 @@',
      '-select 1;',
      '+select 2;',
    ].join('\n');
    assert.deepEqual(computeDiffStats(diff), { files: 1, additions: 1, deletions: 1 });
  });

  it('removed "-- comment" and added "++i" lines are counted', () => {
    const diff = [
      'diff --git a/x.sql b/x.sql',
      '--- a/x.sql',
      '+++ b/x.sql',
      '@@ -1,2 +1,2 @@',
      '--- old comment',
      '+++counter;',
      ' keep',
    ].join('\n');
    assert.deepEqual(computeDiffStats(diff), { files: 1, additions: 1, deletions: 1 });
  });
});

describe('chat health normalisation', () => {
  it('a score or signal of 0 stays 0 instead of reading as a perfect 100', () => {
    const s = normalizeRatCoreStatus({
      available: true,
      runtimes: [],
      chat_health: { level: 'rot', score: 0, syndrome: 'sludge', signal_pct: 0, token_cap: 180000 },
    });
    assert.equal(s.chat_health?.score, 0);
    assert.equal(s.chat_health?.signal_pct, 0);
  });

  it('a missing score still defaults to 100', () => {
    const s = normalizeRatCoreStatus({ available: true, runtimes: [], chat_health: { level: 'ok' } });
    assert.equal(s.chat_health?.score, 100);
    assert.equal(s.chat_health?.signal_pct, 100);
  });
});
