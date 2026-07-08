import test from 'node:test';
import assert from 'node:assert/strict';
import type { SmartNote, WorkspaceDocument } from '../types';
import {
  executeSlashCommand,
  executeSlashCommandWithBridge,
  parseAgentPCliEnvelope,
  parseSlashCommandArgv,
} from './slashCommands';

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

function mockJsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => body,
    }) as Response) as typeof fetch;
}

test('/p status returns indexed document summary and table rows', () => {
  const spec = executeSlashCommand('/p status', TEST_DOCS, TEST_NOTES);
  assert.equal(spec.command, '/p status');
  assert.equal(spec.rows.length, TEST_DOCS.length);
  assert.ok(spec.summary.includes(`${TEST_DOCS.length} indexed documents`));
  assert.equal(spec.source, 'browser-fallback');
  assert.equal(spec.exitCode, 0);
});

test('/p status reports workspace telemetry cleanly when 0 documents are indexed', () => {
  const spec = executeSlashCommand('/p status', [], TEST_NOTES, {
    projectCount: 2,
    threadCount: 5,
    activeRoute: 'codex',
    storageMode: 'synced',
  });
  assert.equal(spec.exitCode, 0);
  assert.deepEqual(spec.columns, ['Metric', 'Value']);
  assert.ok(spec.summary.includes('0 indexed documents'));
  assert.ok(spec.summary.includes('5 threads'));
  assert.ok(spec.rows.some(([k, v]) => k === 'Projects' && v === '2'));
  assert.ok(spec.rows.some(([k, v]) => k === 'Threads' && v === '5'));
  assert.ok(spec.rows.some(([k, v]) => k === 'Active Route' && v === 'codex'));
  assert.ok(spec.rows.some(([k, v]) => k === 'Storage' && v.includes('.rat_workspace.json')));
});

test('/p search runs hybrid search and populates ViewSpec table', () => {
  const spec = executeSlashCommand('/p search Dijkstra', TEST_DOCS, TEST_NOTES);
  assert.ok(spec.rows.length > 0);
  assert.ok(spec.rows[0][0].includes('Cấu trúc dữ liệu'));
});

test('/p dedup reports zero duplicates on clean set and flags duplicate names', () => {
  const clean = executeSlashCommand('/p dedup', TEST_DOCS, TEST_NOTES);
  assert.ok(clean.summary.includes('No duplicate documents detected'));

  const withDupe = [
    ...TEST_DOCS,
    { ...TEST_DOCS[0], id: 'doc-copy', name: 'Quy chế học vụ 2026 (1).pdf' },
  ];
  const flagged = executeSlashCommand('/p dedup', withDupe, TEST_NOTES);
  assert.ok(flagged.summary.includes('Detected 1 duplicate group'));
});

test('parseSlashCommandArgv tokenizes /p commands and quoted arguments', () => {
  assert.deepEqual(parseSlashCommandArgv('/p status'), ['status']);
  assert.deepEqual(parseSlashCommandArgv('/p search "tín chỉ"'), ['search', 'tín chỉ']);
  assert.deepEqual(parseSlashCommandArgv('/tools'), ['tools']);
});

test('executeSlashCommandWithBridge parses agent_p.cli/1 envelope for exit code 0', async () => {
  const fakeFetch = mockJsonFetch({
    bridgeAvailable: true,
    envelope: {
      schema: 'agent_p.cli/1',
      command: 'status',
      argv: ['status'],
      ok: true,
      exit_code: 0,
      data: { indexed_files: 4 },
      view: {
        schema_version: 1,
        title: 'Agent-P Kernel Status',
        blocks: [
          {
            type: 'table',
            data: {
              columns: ['Metric', 'Value'],
              rows: [
                ['Indexed files', '4'],
                ['Notes', '2'],
              ],
            },
          },
        ],
      },
      latency_ms: 42,
      transport: 'python-cli',
    },
  });

  const spec = await executeSlashCommandWithBridge('/p status', TEST_DOCS, TEST_NOTES, fakeFetch);
  assert.equal(spec.source, 'python-cli');
  assert.equal(spec.exitCode, 0);
  assert.equal(spec.title, 'Agent-P Kernel Status');
  assert.deepEqual(spec.columns, ['Metric', 'Value']);
  assert.equal(spec.rows.length, 2);
  assert.equal(spec.refusalNote, undefined);
});

test('parseAgentPCliEnvelope preserves exit codes 1, 2, and 3 with refusalNote on exit 3', () => {
  const exit1 = parseAgentPCliEnvelope(
    {
      schema: 'agent_p.cli/1',
      command: 'status',
      ok: false,
      exit_code: 1,
      data: { error: 'Database locked' },
    },
    '/p status'
  );
  assert.equal(exit1.source, 'python-cli');
  assert.equal(exit1.exitCode, 1);
  assert.equal(exit1.refusalNote, undefined);

  const exit2 = parseAgentPCliEnvelope(
    {
      schema: 'agent_p.cli/1',
      command: 'search',
      ok: false,
      exit_code: 2,
      data: { error: 'Missing required query argument' },
    },
    '/p search'
  );
  assert.equal(exit2.source, 'python-cli');
  assert.equal(exit2.exitCode, 2);

  const exit3 = parseAgentPCliEnvelope(
    {
      schema: 'agent_p.cli/1',
      command: 'ask-file',
      ok: false,
      exit_code: 3,
      data: { error: 'No grounded passage found in selected document.' },
      view: {
        title: 'Refused by guard',
        blocks: [
          {
            type: 'summary',
            data: {
              title: 'Refused by guard',
              text: 'No grounded passage found in selected document.',
              badge: 'exit 3',
            },
          },
        ],
      },
    },
    '/p ask-file foo'
  );
  assert.equal(exit3.source, 'python-cli');
  assert.equal(exit3.exitCode, 3);
  assert.equal(exit3.refusalNote, 'No grounded passage found in selected document.');
});

test('executeSlashCommandWithBridge falls back gracefully and short-circuits browser-only commands locally', async () => {
  const unavailableFetch = mockJsonFetch({
    bridgeAvailable: false,
    reason: 'Python deps not installed',
  });
  const spec1 = await executeSlashCommandWithBridge(
    '/p status',
    TEST_DOCS,
    TEST_NOTES,
    unavailableFetch
  );
  assert.equal(spec1.source, 'browser-fallback');
  assert.equal(spec1.exitCode, 0);
  assert.equal(spec1.rows.length, TEST_DOCS.length);

  const networkErrorFetch = (async () => {
    throw new Error('ECONNREFUSED');
  }) as typeof fetch;
  const spec2 = await executeSlashCommandWithBridge(
    '/p search Dijkstra',
    TEST_DOCS,
    TEST_NOTES,
    networkErrorFetch
  );
  assert.equal(spec2.source, 'browser-fallback');
  assert.ok(spec2.rows.length > 0);

  let fetchCalls = 0;
  const countingFetch = (async () => {
    fetchCalls += 1;
    throw new Error('Should not be called for browser-only commands');
  }) as typeof fetch;

  const spec3 = await executeSlashCommandWithBridge(
    '/p dedup',
    TEST_DOCS,
    TEST_NOTES,
    countingFetch
  );
  assert.equal(fetchCalls, 0);
  assert.equal(spec3.source, 'browser-fallback');
  assert.ok(spec3.summary.includes('No duplicate documents detected'));
});
