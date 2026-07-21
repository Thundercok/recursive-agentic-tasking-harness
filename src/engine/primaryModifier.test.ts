import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrimaryModifier } from './keyboardShortcuts.ts';

test('on a Mac only ⌘ opens the palette and toggles panels; Ctrl+B/P/K stay text-editing keys in the composer', () => {
  assert.equal(isPrimaryModifier({ metaKey: true, ctrlKey: false }, true), true);
  assert.equal(isPrimaryModifier({ metaKey: false, ctrlKey: true }, true), false);
});

test('on Windows and Linux Ctrl is the modifier', () => {
  assert.equal(isPrimaryModifier({ metaKey: false, ctrlKey: true }, false), true);
  assert.equal(isPrimaryModifier({ metaKey: true, ctrlKey: false }, false), false);
  assert.equal(isPrimaryModifier({}, false), false);
});
