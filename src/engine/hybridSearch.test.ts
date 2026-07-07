import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceDocument } from '../types';
import {
  foldVietnamese,
  hybridSearchPages,
  verifyAnswerAgainstEvidence,
} from './hybridSearch';

const TEST_DOCS: WorkspaceDocument[] = [
  {
    id: 'doc-quy-che-2026',
    name: 'Quy chế học vụ 2026.pdf',
    kind: 'pdf',
    sizeBytes: 122880,
    addedAt: '2026-11-30',
    category: 'Học vụ',
    pages: [
      {
        pageNumber: 8,
        heading: 'Mục 8 · Chuyển đổi tín chỉ',
        text: 'Điều kiện chuyển tiếp và công nhận tín chỉ tương đương giữa hai chương trình: học phần đạt từ điểm C trở lên (6.5/10), độ tương đồng tối thiểu 80%, thời hạn bảo lưu không quá 5 năm.',
      },
    ],
  },
  {
    id: 'doc-dsa-lectures',
    name: 'Cấu trúc dữ liệu & Giải thuật.md',
    kind: 'md',
    sizeBytes: 46080,
    addedAt: '2026-11-30',
    category: 'Bài giảng',
    pages: [
      {
        pageNumber: 7,
        heading: 'Đường đi ngắn nhất',
        text: 'Thuật toán Dijkstra tìm đường đi ngắn nhất cho đồ thị trọng số không âm. Khi đồ thị có cạnh trọng số âm, cần dùng Bellman-Ford.',
      },
    ],
  },
];

test('foldVietnamese strips diacritics and maps đ to d', () => {
  assert.equal(foldVietnamese('Điều kiện công nhận tín chỉ'), 'dieu kien cong nhan tin chi');
  assert.equal(foldVietnamese('Đồ thị Red-Black Tree'), 'do thi red-black tree');
});

test('hybridSearchPages retrieves page 8 for credit recognition query', () => {
  const hits = hybridSearchPages(
    TEST_DOCS,
    'Điều kiện chuyển tiếp và công nhận tín chỉ tương đương giữa hai chương trình là gì?'
  );
  assert.ok(hits.length > 0, 'Expected at least one matching page');
  assert.equal(hits[0].docId, 'doc-quy-che-2026');
  assert.equal(hits[0].pageNumber, 8);
});

test('hybridSearchPages retrieves Dijkstra page from DSA lecture notes', () => {
  const hits = hybridSearchPages(TEST_DOCS, 'Dijkstra trọng số âm Bellman-Ford');
  assert.ok(hits.length > 0);
  assert.equal(hits[0].docId, 'doc-dsa-lectures');
  assert.equal(hits[0].pageNumber, 7);
});

test('hybridSearchPages caps match scores at 1.0 (100%) even on exact full-page matches', () => {
  const exactQuery =
    'Điều kiện chuyển tiếp và công nhận tín chỉ tương đương giữa hai chương trình: học phần đạt từ điểm C trở lên (6.5/10), độ tương đồng tối thiểu 80%, thời hạn bảo lưu không quá 5 năm.';
  const hits = hybridSearchPages(TEST_DOCS, exactQuery);
  assert.ok(hits.length > 0);
  for (const hit of hits) {
    assert.ok(hit.score <= 1, `Expected hit.score <= 1, got ${hit.score}`);
    assert.ok(Math.round(hit.score * 100) <= 100, `Expected percentage <= 100, got ${Math.round(hit.score * 100)}`);
  }
});

test('hybridSearchPages enforces evidence gate and returns empty on out-of-scope query', () => {
  const hits1 = hybridSearchPages(
    TEST_DOCS,
    'Giá cổ phiếu công ty dầu khí hôm nay tăng bao nhiêu?',
    { docId: 'doc-quy-che-2026' }
  );
  assert.equal(hits1.length, 0);

  const hits2 = hybridSearchPages(
    TEST_DOCS,
    'Lịch thi cuối kỳ môn Kỹ thuật số là ngày nào?',
    { docId: 'doc-quy-che-2026' }
  );
  assert.equal(hits2.length, 0);
});

test('verifyAnswerAgainstEvidence passes grounded claims and fails hallucinated numbers', () => {
  const evidence = [
    'Học phần đạt từ điểm C trở lên (6.5/10). Độ tương đồng đạt tối thiểu 80%. Thời hạn bảo lưu không quá 5 năm.',
  ];
  const good = verifyAnswerAgainstEvidence(
    'Học phần đạt điểm C trở lên, độ tương đồng tối thiểu 80%, thời hạn bảo lưu không quá 5 năm.',
    evidence
  );
  assert.equal(good.passed, true);
  assert.equal(good.label, 'đạt kiểm tra');

  const bad = verifyAnswerAgainstEvidence(
    'Sinh viên phải nộp lệ phí 950000 đồng và bảo lưu 12 năm.',
    evidence
  );
  assert.equal(bad.passed, false);
  assert.equal(bad.label, 'chưa khớp nguồn');
});
