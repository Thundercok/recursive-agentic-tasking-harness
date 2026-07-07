import test from 'node:test';
import assert from 'node:assert/strict';
import { SEED_DOCUMENTS, SEED_NOTES } from '../data/seedDocuments';
import { executeSlashCommand } from './slashCommands';

test('/rat status returns indexed document summary and table rows', () => {
  const spec = executeSlashCommand('/rat status', SEED_DOCUMENTS, SEED_NOTES);
  assert.equal(spec.command, '/rat status');
  assert.equal(spec.rows.length, SEED_DOCUMENTS.length);
  assert.ok(spec.summary.includes(`${SEED_DOCUMENTS.length} tài liệu`));
});

test('/rat search runs hybrid search and populates ViewSpec table', () => {
  const spec = executeSlashCommand('/rat search Dijkstra', SEED_DOCUMENTS, SEED_NOTES);
  assert.ok(spec.rows.length > 0);
  assert.ok(spec.rows[0][0].includes('Cấu trúc dữ liệu'));
});

test('/rat dedup reports zero duplicates on seeded set and flags duplicate names', () => {
  const clean = executeSlashCommand('/rat dedup', SEED_DOCUMENTS, SEED_NOTES);
  assert.ok(clean.summary.includes('Không phát hiện'));

  const withDupe = [
    ...SEED_DOCUMENTS,
    { ...SEED_DOCUMENTS[0], id: 'doc-copy', name: 'Quy chế học vụ 2026 (1).pdf' },
  ];
  const flagged = executeSlashCommand('/rat dedup', withDupe, SEED_NOTES);
  assert.ok(flagged.summary.includes('Phát hiện 1 nhóm'));
});
