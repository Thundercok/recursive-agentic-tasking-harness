import test from 'node:test';
import assert from 'node:assert/strict';
import type { SmartNote, WorkspaceDocument } from '../types';
import {
  DESK_STORAGE_KEY,
  LEGACY_DOCS_KEY,
  LEGACY_NOTES_KEY,
  addDocumentsToLibrary,
  loadDeskStorage,
  removeDocumentFromLibrary,
  saveDeskStorage,
  type StorageLike,
} from './deskStorage';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

const sampleDoc: WorkspaceDocument = {
  id: 'doc-1',
  name: 'lecture-notes.md',
  kind: 'md',
  sizeBytes: 512,
  addedAt: '2026-12-02',
  category: 'Tài liệu',
  isSeeded: false,
  pages: [{ pageNumber: 1, heading: 'Intro', text: 'Hello RAT Desk.' }],
};

const sampleNote: SmartNote = {
  id: 'note-1',
  title: 'Review chapter 2',
  content: 'Remember key definitions.',
  tags: ['Study'],
  updatedAt: '2026-12-02',
};

test('loadDeskStorage returns empty arrays when storage is empty or unavailable', () => {
  assert.deepEqual(loadDeskStorage(null), { documents: [], notes: [] });
  assert.deepEqual(loadDeskStorage(createMemoryStorage()), { documents: [], notes: [] });
});

test('saveDeskStorage and loadDeskStorage round-trip documents and notes cleanly', () => {
  const mem = createMemoryStorage();
  const saved = saveDeskStorage({ documents: [sampleDoc], notes: [sampleNote] }, mem);
  assert.equal(saved, true);

  const loaded = loadDeskStorage(mem);
  assert.equal(loaded.documents.length, 1);
  assert.equal(loaded.documents[0].name, 'lecture-notes.md');
  assert.equal(loaded.notes.length, 1);
  assert.equal(loaded.notes[0].title, 'Review chapter 2');
});

test('loadDeskStorage safely handles corrupt JSON and throwing storage', () => {
  const corrupt = createMemoryStorage({ [DESK_STORAGE_KEY]: '{not-valid-json' });
  assert.deepEqual(loadDeskStorage(corrupt), { documents: [], notes: [] });

  const throwingStorage: StorageLike = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
  assert.deepEqual(loadDeskStorage(throwingStorage), { documents: [], notes: [] });
  assert.equal(saveDeskStorage({ documents: [sampleDoc], notes: [] }, throwingStorage), false);
});

test('loadDeskStorage migrates legacy split document and note keys into unified key', () => {
  const mem = createMemoryStorage({
    [LEGACY_DOCS_KEY]: JSON.stringify([sampleDoc]),
    [LEGACY_NOTES_KEY]: JSON.stringify([sampleNote]),
  });

  const loaded = loadDeskStorage(mem);
  assert.equal(loaded.documents.length, 1);
  assert.equal(loaded.notes.length, 1);
  assert.ok(mem.getItem(DESK_STORAGE_KEY), 'unified storage key should be populated after migration');
});

test('addDocumentsToLibrary and removeDocumentFromLibrary keep library count accurate', () => {
  const doc2: WorkspaceDocument = { ...sampleDoc, id: 'doc-2', name: 'syllabus.txt' };
  const afterAdd = addDocumentsToLibrary([], [sampleDoc]);
  assert.equal(afterAdd.length, 1);

  const afterSecond = addDocumentsToLibrary(afterAdd, [doc2, sampleDoc]);
  assert.equal(afterSecond.length, 2);
  assert.equal(afterSecond[0].id, 'doc-2');

  const afterRemove = removeDocumentFromLibrary(afterSecond, 'doc-2');
  assert.equal(afterRemove.length, 1);
  assert.equal(afterRemove[0].id, 'doc-1');
});
