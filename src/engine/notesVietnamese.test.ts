import test from 'node:test';
import assert from 'node:assert/strict';
import { noteExportFileName, noteMatchesQuery } from './noteSorting.ts';
import type { SmartNote } from '../types.ts';

const note = (title: string, content = ''): SmartNote =>
  ({ id: 'n', title, content, tags: [], createdAt: '', updatedAt: '' }) as SmartNote;

test('note filter finds Vietnamese titles typed without accents, and NFD titles', () => {
  assert.equal(noteMatchesQuery(note('Kế hoạch dự án'), 'ke hoach'), true);
  assert.equal(noteMatchesQuery(note('Ghi chú họp'.normalize('NFD')), 'ghi chú'), true);
  assert.equal(noteMatchesQuery(note('Đường dẫn'), 'duong'), true);
  assert.equal(noteMatchesQuery(note('Other', 'nội dung'), 'noi dung'), true);
  assert.equal(noteMatchesQuery(note('Other'), 'zzz'), false);
});

test('exported note file names keep Vietnamese letters instead of turning them into dashes', () => {
  assert.equal(noteExportFileName('Kế hoạch dự án'), 'kế-hoạch-dự-án.md');
  assert.equal(noteExportFileName('  Release: v2 / notes! '), 'release-v2-notes.md');
  assert.equal(noteExportFileName('🚀🚀'), 'note.md');
});
