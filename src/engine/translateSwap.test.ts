import test from 'node:test';
import assert from 'node:assert/strict';
import { swapTranslationSource, translationNoteTitle } from './translateBridge.ts';
import type { TranslationRecord } from '../types';

const rec = {
  id: 'tr-1',
  direction: 'en-vi',
  sourceText: 'Hello world',
  translatedText: 'Xin chào thế giới',
  glossary: [],
  source: 'gemini',
  engine: 'gemini',
  createdAt: '2026-01-01',
} as TranslationRecord;

test('swapping twice brings the English text back instead of leaving Vietnamese under English → Vietnamese', () => {
  const once = swapTranslationSource('Hello world', rec);
  assert.equal(once, 'Xin chào thế giới');
  assert.equal(swapTranslationSource(once, rec), 'Hello world');
});

test('text the user typed after translating is kept on swap', () => {
  assert.equal(swapTranslationSource('Something new', rec), 'Something new');
  assert.equal(swapTranslationSource('Hello world', null), 'Hello world');
});

test('saved translations get a title from their text, not the same "Translation (EN → VI)" for all', () => {
  const t = translationNoteTitle(rec);
  assert.match(t, /Hello world/);
  assert.match(t, /EN → VI/);
  const long = translationNoteTitle({ ...rec, sourceText: 'word '.repeat(40) });
  assert.ok(Array.from(long).length <= 72, long);
});
