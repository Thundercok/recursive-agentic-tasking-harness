import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendArchivePage,
  archivePageUrl,
  loadMoreLabel,
  parseArchivePage,
  readArchivePages,
} from './archivePaging';
import type { ArchiveEntryRecord } from './workGraph';

const entry = (i: number) => ({ key: `claude:p/s${i}.jsonl`, source: 'claude', id: `p/s${i}.jsonl` }) as ArchiveEntryRecord;
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => entry(from + i));

/** A server holding `n` entries that answers pages as /api/rat/archive/entries does. */
function server(n: number, asked: string[]) {
  return async (url: string) => {
    asked.push(url);
    const q = new URL(url, 'http://x').searchParams;
    const offset = Number(q.get('offset') ?? 0);
    const limit = Number(q.get('limit') ?? 100);
    const entries = range(offset, Math.min(n, offset + limit));
    const next = offset + entries.length;
    return { available: true, entries, total: n, offset, nextOffset: next < n ? next : null, asOf: 1767139200 };
  };
}

test('the Desk asks for the first page of 100 and keeps the asOf for the next', () => {
  const ask = '/api/rat/archive/entries?includeDeep=1&source=claude%2Cantigravity%2Crat_state&withRepo=1';
  assert.equal(archivePageUrl(0), `${ask}&limit=100`);
  assert.equal(archivePageUrl(100, 100, 1767139200), `${ask}&limit=100&offset=100&asOf=1767139200`);
  assert.equal(archivePageUrl(0, 9999), `${ask}&limit=500`);
});

test("the Desk asks only for the chats it can show: no checkout docs, none without a repository", () => {
  const q = new URL(archivePageUrl(0), 'http://x').searchParams;
  assert.deepEqual(q.get('source')?.split(','), ['claude', 'antigravity', 'rat_state']);
  assert.equal(q.get('withRepo'), '1');
});

test('a page says what is left; an older server without a total is one page', () => {
  const page = parseArchivePage({ available: true, entries: range(0, 100), total: 230, nextOffset: 100, asOf: 5 });
  assert.equal(page?.nextOffset, 100);
  assert.equal(loadMoreLabel({ nextOffset: 100, total: 230, asOf: 5 }, 100), 'Load more (130 left)');
  assert.equal(loadMoreLabel({ nextOffset: null, total: 230, asOf: 5 }, 230), null);
  const old = parseArchivePage({ available: true, entries: range(0, 25) });
  assert.deepEqual([old?.total, old?.nextOffset], [25, null]);
  assert.equal(parseArchivePage({ available: false, entries: [] }), null);
});

test('Load more adds the next page after the first, once each', () => {
  const merged = appendArchivePage(range(0, 100), [...range(99, 130)]);
  assert.equal(merged.length, 130);
  assert.deepEqual(merged.map((e) => e.key), range(0, 130).map((e) => e.key));
});

test('a refresh reads as many entries as were loaded, so Load more is not undone', async () => {
  const asked: string[] = [];
  const first = await readArchivePages(server(1234, asked), 0);
  assert.equal(first?.entries.length, 100);
  assert.deepEqual(first?.paging, { nextOffset: 100, total: 1234, asOf: 1767139200 });

  asked.length = 0;
  const again = await readArchivePages(server(1234, asked), 700);
  assert.equal(again?.entries.length, 700);
  assert.deepEqual(again?.entries.map((e) => e.key), range(0, 700).map((e) => e.key));
  assert.equal(again?.paging.nextOffset, 700);
  assert.equal(asked.length, 2, 'two pages of at most 500');
  assert.match(asked[1], /offset=500&asOf=1767139200/);

  const small = await readArchivePages(server(40, []), 0);
  assert.deepEqual([small?.entries.length, small?.paging.nextOffset], [40, null]);
});

test('the Desk reads the archive in pages and the rail offers Load more', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const app = fs.readFileSync(path.join(import.meta.dirname, '..', 'App.tsx'), 'utf8');
  assert.doesNotMatch(app, /archive\/entries\?includeDeep=1'/, 'no more one fixed request of 25');
  assert.match(app, /readArchivePages\(/);
  assert.match(app, /onLoadMoreArchive=\{loadMoreArchive\}/);
  const rail = fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'WorkspaceLeftRail.tsx'), 'utf8');
  assert.match(rail, /data-testid="rail-archive-load-more"/);
});
