import test from 'node:test';
import assert from 'node:assert/strict';
import type { SmartNote, WorkspaceDocument } from '../types';
import { executeSlashCommand } from './slashCommands';

const TEST_DOCS: WorkspaceDocument[] = [
  {
    id: 'doc-quy-che-2026',
    name: 'Quy chế học vụ 2026.pdf',
    kind: 'pdf',
    sizeBytes: 122880,
    addedAt: '2026-11-30',
    category: 'Học vụ',
    pages: [{ pageNumber: 8, heading: 'Chuyển đổi tín chỉ', text: 'Điều kiện chuyển đổi tín chỉ.' }],
  },
  {
    id: 'doc-dsa-lectures',
    name: 'Cấu trúc dữ liệu & Giải thuật.md',
    kind: 'md',
    sizeBytes: 46080,
    addedAt: '2026-11-30',
    category: 'Bài giảng',
    pages: [{ pageNumber: 7, heading: 'Đường đi ngắn nhất', text: 'Thuật toán Dijkstra và Bellman-Ford.' }],
  },
];

const TEST_NOTES: SmartNote[] = [
  {
    id: 'note-1',
    title: 'Ghi chú ôn tập',
    content: 'Kiểm tra trọng số cạnh trước khi chọn Dijkstra.',
    tags: ['DSA'],
    updatedAt: '2026-11-30',
  },
];

test('/rat status returns indexed document summary and table rows', () => {
  const spec = executeSlashCommand('/rat status', TEST_DOCS, TEST_NOTES);
  assert.equal(spec.command, '/rat status');
  assert.equal(spec.rows.length, TEST_DOCS.length);
  assert.ok(spec.summary.includes(`${TEST_DOCS.length} tài liệu`));
});

test('/rat search runs hybrid search and populates ViewSpec table', () => {
  const spec = executeSlashCommand('/rat search Dijkstra', TEST_DOCS, TEST_NOTES);
  assert.ok(spec.rows.length > 0);
  assert.ok(spec.rows[0][0].includes('Cấu trúc dữ liệu'));
});

test('/rat dedup reports zero duplicates on clean set and flags duplicate names', () => {
  const clean = executeSlashCommand('/rat dedup', TEST_DOCS, TEST_NOTES);
  assert.ok(clean.summary.includes('Không phát hiện'));

  const withDupe = [
    ...TEST_DOCS,
    { ...TEST_DOCS[0], id: 'doc-copy', name: 'Quy chế học vụ 2026 (1).pdf' },
  ];
  const flagged = executeSlashCommand('/rat dedup', withDupe, TEST_NOTES);
  assert.ok(flagged.summary.includes('Phát hiện 1 nhóm'));
});
