import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  patchGraphSnapshot,
  readGraphSnapshot,
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOT_MAX_CHARS,
  type SnapshotStorage,
} from './graphCache';

function memoryStorage(): SnapshotStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const graph = (project: string) => ({ available: true, project, head: 'abc', source: 'live' as const, nodes: [], edges: [] });

describe('graph snapshot', () => {
  it('merges patches and keeps the areas of other repos', () => {
    const s = memoryStorage();
    patchGraphSnapshot({ line: { a: 1 }, activeRepoId: 'rat' }, s, 1000);
    patchGraphSnapshot({ capability: { rat: graph('rat') } }, s, 2000);
    patchGraphSnapshot({ capability: { beauty: graph('beauty') } }, s, 3000);
    const got = readGraphSnapshot<{ a: number }>(s, 3000)!;
    assert.deepEqual(got.line, { a: 1 });
    assert.equal(got.activeRepoId, 'rat');
    assert.deepEqual(Object.keys(got.capability).sort(), ['beauty', 'rat']);
    assert.equal(got.savedAt, 3000);
  });

  it('ignores a snapshot that is too old, from the future, or broken', () => {
    const s = memoryStorage();
    patchGraphSnapshot({ line: 1 }, s, 1000);
    assert.equal(readGraphSnapshot(s, 1000 + SNAPSHOT_MAX_AGE_MS + 1), null);
    assert.equal(readGraphSnapshot(s, 500), null);
    s.data.set([...s.data.keys()][0], '{not json');
    assert.equal(readGraphSnapshot(s, 1000), null);
    assert.equal(readGraphSnapshot(null), null);
  });

  it('drops an oversized snapshot and survives full or blocked storage', () => {
    const s = memoryStorage();
    patchGraphSnapshot({ line: 'x'.repeat(SNAPSHOT_MAX_CHARS + 1) }, s, 1000);
    assert.equal(s.data.size, 0);
    const full: SnapshotStorage = {
      getItem: () => null,
      removeItem: () => {},
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    assert.doesNotThrow(() => patchGraphSnapshot({ line: 1 }, full, 1));
  });
});
