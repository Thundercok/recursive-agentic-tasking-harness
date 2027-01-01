import test from 'node:test';
import assert from 'node:assert/strict';
import { formatShortcutLabel, shortcutKeysForDisplay } from './keyboardShortcuts.ts';

test('Windows and Linux see Ctrl and Shift instead of the Mac ⌘ and ⇧ symbols', () => {
  assert.equal(formatShortcutLabel('⌘K', false), 'Ctrl+K');
  assert.equal(formatShortcutLabel('⌘⇧R', false), 'Ctrl+Shift+R');
  assert.equal(formatShortcutLabel('Command palette & shortcuts (⌘K)', false), 'Command palette & shortcuts (Ctrl+K)');
  assert.equal(formatShortcutLabel('⌘K palette · ⌘P projects', false), 'Ctrl+K palette · Ctrl+P projects');
  assert.equal(formatShortcutLabel('⇧Tab', false), 'Shift+Tab');
  assert.equal(formatShortcutLabel('⇧↵', false), 'Shift+↵');
});

test('a Mac keeps the symbols', () => {
  assert.equal(formatShortcutLabel('⌘⇧R', true), '⌘⇧R');
});

test('shortcut keycaps follow the same platform mapping', () => {
  assert.deepEqual(shortcutKeysForDisplay(['⌘', 'K'], false), ['Ctrl', 'K']);
  assert.deepEqual(shortcutKeysForDisplay(['⌘', 'Shift', 'Z'], true), ['⌘', 'Shift', 'Z']);
});
