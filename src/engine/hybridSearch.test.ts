import test from 'node:test';
import assert from 'node:assert/strict';
import { SEED_DOCUMENTS } from '../data/seedDocuments';
import {
  foldVietnamese,
  hybridSearchPages,
  verifyAnswerAgainstEvidence,
} from './hybridSearch';

test('foldVietnamese strips diacritics and maps đ to d', () => {
  assert.equal(foldVietnamese('Điều kiện công nhận tín chỉ'), 'dieu kien cong nhan tin chi');
  assert.equal(foldVietnamese('Đồ thị Red-Black Tree'), 'do thi red-black tree');
});

test('hybridSearchPages retrieves page 8 for credit recognition query', () => {
  const hits = hybridSearchPages(
    SEED_DOCUMENTS,
    'Điều kiện chuyển tiếp và công nhận tín chỉ tương đương giữa hai chương trình là gì?'
  );
  assert.ok(hits.length > 0, 'Expected at least one matching page');
  assert.equal(hits[0].docId, 'doc-quy-che-2026');
  assert.equal(hits[0].pageNumber, 8);
});

test('hybridSearchPages retrieves Dijkstra page from DSA lecture notes', () => {
  const hits = hybridSearchPages(SEED_DOCUMENTS, 'Dijkstra trọng số âm Bellman-Ford');
  assert.ok(hits.length > 0);
  assert.equal(hits[0].docId, 'doc-dsa-lectures');
  assert.equal(hits[0].pageNumber, 7);
});

test('hybridSearchPages enforces evidence gate and returns empty on out-of-scope query', () => {
  const hits1 = hybridSearchPages(
    SEED_DOCUMENTS,
    'Giá cổ phiếu công ty dầu khí hôm nay tăng bao nhiêu?',
    { docId: 'doc-quy-che-2026' }
  );
  assert.equal(hits1.length, 0);

  const hits2 = hybridSearchPages(
    SEED_DOCUMENTS,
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
