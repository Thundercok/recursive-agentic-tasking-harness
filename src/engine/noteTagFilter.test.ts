import test from 'node:test';
import assert from 'node:assert/strict';
import { noteMatchesQuery } from './noteSorting.ts';
import type { SmartNote } from '../types';

const note: SmartNote = {
  id: 'n1',
  title: 'Deploy checklist',
  content: 'steps',
  tags: ['Translation', 'Dự án'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as SmartNote;

test('the notes filter finds a note by the tag shown under its title', () => {
  assert.equal(noteMatchesQuery(note, 'translation'), true);
  assert.equal(noteMatchesQuery(note, 'du an'), true);
  assert.equal(noteMatchesQuery(note, 'unrelated'), false);
});
