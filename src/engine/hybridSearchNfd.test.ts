import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceDocument } from '../types';
import { hybridSearchPages } from './hybridSearch.ts';

test('search snippet shows the hit for decomposed (NFD) Vietnamese text', () => {
  const filler = 'Hệ thống điều phối các tác vụ được ghi nhận đầy đủ trong nhật ký vận hành. '.repeat(12);
  const text = (filler + 'Cấu hình worktree giúp cô lập từng agent khi chạy song song.').normalize('NFD');
  const docs = [
    { id: 'd', name: 'ghi-chu.md', kind: 'md', sizeBytes: 1, category: 'c', pages: [{ pageNumber: 1, text }] },
  ] as unknown as WorkspaceDocument[];
  const [hit] = hybridSearchPages(docs, 'worktree');
  assert.ok(hit);
  assert.ok(hit.snippet.includes('worktree'), `snippet misses the hit: ${hit.snippet}`);
});
