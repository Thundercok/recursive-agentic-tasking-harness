import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLook, readTheme } from './look';

const holding = (value: string | null) => ({ getItem: () => value });

test('the Desk is a dark map until the user picks something else', () => {
  assert.equal(readTheme(holding(null)), 'dark');
  assert.equal(readLook(holding(null)), 'map');
  assert.equal(readTheme(null), 'dark');
});

test('a saved choice is kept, and an unknown one falls back', () => {
  assert.equal(readTheme(holding('light')), 'light');
  assert.equal(readLook(holding('paper')), 'paper');
  assert.equal(readTheme(holding('sepia')), 'dark');
});

test('storage that is switched off does not stop the page', () => {
  const off = { getItem: () => { throw new Error('denied'); } };
  assert.equal(readTheme(off), 'dark');
  assert.equal(readLook(off), 'map');
});
