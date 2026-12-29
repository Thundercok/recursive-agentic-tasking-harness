import test from 'node:test';
import assert from 'node:assert/strict';
import { loadComposerDraft, saveComposerDraft } from './turnExecutionHelpers.ts';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    size: () => data.size,
  };
}

test('an unsent draft survives a reload and stays with its own thread', () => {
  const store = memoryStorage();
  saveComposerDraft(store, 'conv-a', 'half-written prompt about the parser');
  saveComposerDraft(store, 'conv-b', 'other thread');
  assert.equal(loadComposerDraft(store, 'conv-a'), 'half-written prompt about the parser');
  assert.equal(loadComposerDraft(store, 'conv-b'), 'other thread');
  assert.equal(loadComposerDraft(store, 'conv-c'), '');
});

test('sending (an empty draft) forgets it, and a broken store never throws', () => {
  const store = memoryStorage();
  saveComposerDraft(store, 'conv-a', 'x');
  saveComposerDraft(store, 'conv-a', '');
  assert.equal(loadComposerDraft(store, 'conv-a'), '');
  const broken = { getItem: () => '{not json', setItem: () => { throw new Error('quota'); } };
  assert.equal(loadComposerDraft(broken, 'conv-a'), '');
  assert.doesNotThrow(() => saveComposerDraft(broken, 'conv-a', 'y'));
});
