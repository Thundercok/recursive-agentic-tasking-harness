import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeClearAction, isImeComposing, shouldGlobalEscapeStopStream } from './composerKeys.ts';

test('Enter that confirms a Vietnamese/IME composition is not a send', () => {
  assert.equal(isImeComposing({ key: 'Enter', isComposing: true }), true);
  assert.equal(isImeComposing({ key: 'Enter', keyCode: 229 }), true);
  assert.equal(isImeComposing({ key: 'Enter', isComposing: false, keyCode: 13 }), false);
});

test('Esc that closes a dialog, or that the composer already handled, does not also stop the reply', () => {
  assert.equal(shouldGlobalEscapeStopStream({ key: 'Escape', defaultPrevented: false }, true), false);
  assert.equal(shouldGlobalEscapeStopStream({ key: 'Escape', defaultPrevented: true }, false), false);
  assert.equal(shouldGlobalEscapeStopStream({ key: 'Escape', defaultPrevented: false }, false), true);
  assert.equal(shouldGlobalEscapeStopStream({ key: 'a', defaultPrevented: false }, false), false);
});

test('one Esc on a draft only arms the clear; a second Esc soon after clears it', () => {
  assert.equal(escapeClearAction(null, 10_000), 'arm');
  assert.equal(escapeClearAction(9_000, 10_000), 'clear');
  assert.equal(escapeClearAction(5_000, 10_000), 'arm');
});
