import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLook, readTheme } from './look';

const holding = (value: string | null) => ({ getItem: () => value });

test('the Desk is a light map until the user picks something else', () => {
  assert.equal(readTheme(holding(null)), 'light');
  assert.equal(readLook(holding(null)), 'map');
  assert.equal(readTheme(null), 'light');
});

test('a saved choice is kept, and an unknown one falls back', () => {
  assert.equal(readTheme(holding('light')), 'light');
  assert.equal(readTheme(holding('dark')), 'dark');
  assert.equal(readLook(holding('paper')), 'paper');
  assert.equal(readTheme(holding('sepia')), 'light');
});

test('storage that is switched off does not stop the page', () => {
  const off = { getItem: () => { throw new Error('denied'); } };
  assert.equal(readTheme(off), 'light');
  assert.equal(readLook(off), 'map');
});
