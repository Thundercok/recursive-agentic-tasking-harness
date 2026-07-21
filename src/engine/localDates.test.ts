import test from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'Asia/Ho_Chi_Minh';
const { formatNoteDateLabel, localDateStamp } = await import('./noteSorting.ts');

test('a note saved at 01:30 in Vietnam shows that day, not the UTC day before', () => {
  assert.equal(formatNoteDateLabel('2026-12-16T18:30:00.000Z'), '2026-12-17');
  assert.equal(formatNoteDateLabel('2026-12-16T03:00:00.000Z'), '2026-12-16');
});

test('a plain date or text label is shown as written', () => {
  assert.equal(formatNoteDateLabel('2026-12-16'), '2026-12-16');
  assert.equal(formatNoteDateLabel('yesterday'), 'yesterday');
  assert.equal(formatNoteDateLabel(undefined), '');
});

test('the backup file name uses the local date', () => {
  assert.equal(localDateStamp(new Date('2026-12-16T18:30:00.000Z')), '2026-12-17');
});
