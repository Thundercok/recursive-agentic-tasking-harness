/**
 * The archive's chats come a page at a time (GET /api/rat/archive/entries): the Desk reads the first page, and
 * "Load more" reads the next. The server keeps the archive's own order across pages when it is given the `asOf` of
 * the first one.
 */
import type { ArchiveEntryRecord } from './workGraph';

/** Entries in a page the Desk asks for; the server allows up to 500. */
export const ARCHIVE_PAGE_SIZE = 100;
const ARCHIVE_PAGE_MAX = 500;

export interface ArchivePage {
  entries: ArchiveEntryRecord[];
  total: number;
  /** Where the next page starts; null when this was the last. */
  nextOffset: number | null;
  asOf: number | null;
}

/** What the Desk has read of the archive, and what is left to read. */
export interface ArchivePaging {
  nextOffset: number | null;
  total: number;
  asOf: number | null;
}

/**
 * The sources the Desk shows chats from. Not "all": that holds the server checkout's own docs, which belong to no
 * project, so they took page slots and "Load more" counted them without ever showing them.
 */
export const DESK_ARCHIVE_SOURCES = 'claude,antigravity,rat_state';

export function archivePageUrl(offset: number, limit: number = ARCHIVE_PAGE_SIZE, asOf?: number | null): string {
  // withRepo: the Desk shows an entry under its project, so the page (and its total) leaves out those with none
  const params = new URLSearchParams({
    includeDeep: '1',
    source: DESK_ARCHIVE_SOURCES,
    withRepo: '1',
    limit: String(Math.min(Math.max(1, limit), ARCHIVE_PAGE_MAX)),
  });
  if (offset > 0) params.set('offset', String(offset));
  if (asOf) params.set('asOf', String(asOf));
  return `/api/rat/archive/entries?${params.toString()}`;
}

/** The page in a server answer; null when the archive did not answer. An older server sends no total: one page. */
export function parseArchivePage(payload: unknown): ArchivePage | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as { available?: unknown; entries?: unknown; total?: unknown; nextOffset?: unknown; asOf?: unknown };
  if (!p.available || !Array.isArray(p.entries)) return null;
  const entries = p.entries as ArchiveEntryRecord[];
  const total = typeof p.total === 'number' && p.total >= entries.length ? p.total : entries.length;
  const nextOffset = typeof p.nextOffset === 'number' && p.nextOffset > 0 && p.nextOffset < total ? p.nextOffset : null;
  const asOf = typeof p.asOf === 'number' && p.asOf > 0 ? p.asOf : null;
  return { entries, total, nextOffset, asOf };
}

/** The entries read so far with a further page after them; one that came again (a file changed meanwhile) once. */
export function appendArchivePage(
  have: readonly ArchiveEntryRecord[],
  page: readonly ArchiveEntryRecord[]
): ArchiveEntryRecord[] {
  const seen = new Set(have.map((e) => e.key));
  return [...have, ...page.filter((e) => !seen.has(e.key) && seen.add(e.key))];
}

/** "Load more" says how many are left to load. */
export function loadMoreLabel(paging: ArchivePaging | null, loaded: number): string | null {
  if (!paging || paging.nextOffset === null) return null;
  const left = Math.max(0, paging.total - loaded);
  return left > 0 ? `Load more (${left} left)` : 'Load more';
}

/**
 * Reads the archive again from the top, as many entries as the Desk had loaded (at least one page), so that a
 * refresh after a turn does not drop the pages "Load more" added.
 */
export async function readArchivePages(
  fetchPage: (url: string) => Promise<unknown>,
  want: number
): Promise<{ entries: ArchiveEntryRecord[]; paging: ArchivePaging } | null> {
  let entries: ArchiveEntryRecord[] = [];
  let offset = 0;
  let asOf: number | null = null;
  let total = 0;
  let page: ArchivePage | null = null;
  const target = Math.max(ARCHIVE_PAGE_SIZE, want);
  for (;;) {
    const limit = Math.min(ARCHIVE_PAGE_MAX, Math.max(ARCHIVE_PAGE_SIZE, target - entries.length));
    page = parseArchivePage(await fetchPage(archivePageUrl(offset, limit, asOf)));
    if (!page) return entries.length ? { entries, paging: { nextOffset: offset, total, asOf } } : null;
    asOf = asOf ?? page.asOf;
    total = page.total;
    entries = appendArchivePage(entries, page.entries);
    if (page.nextOffset === null || entries.length >= target) break;
    offset = page.nextOffset;
  }
  return { entries, paging: { nextOffset: page.nextOffset, total, asOf } };
}
