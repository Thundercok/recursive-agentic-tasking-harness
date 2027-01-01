import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveGlobalShortcut } from './keyboardShortcuts';

test('resolveGlobalShortcut maps Cmd/Ctrl+1/2/3/4, Cmd+K, Cmd+/, and Esc accurately', () => {
  assert.equal(resolveGlobalShortcut({ key: 'k', metaKey: true }), 'quick_jump');
  assert.equal(resolveGlobalShortcut({ key: 'K', ctrlKey: true }), 'quick_jump');
  assert.equal(resolveGlobalShortcut({ key: '1', metaKey: true }), 'view_chats');
  assert.equal(resolveGlobalShortcut({ key: '2', ctrlKey: true }), 'view_files');
  assert.equal(resolveGlobalShortcut({ key: '3', metaKey: true }), 'view_inbox');
  assert.equal(resolveGlobalShortcut({ key: '4', metaKey: true }), 'view_list');
  assert.equal(resolveGlobalShortcut({ key: '/', metaKey: true }), 'shortcuts_help');
  assert.equal(resolveGlobalShortcut({ key: 'Escape' }), 'escape');
});

test('resolveGlobalShortcut respects IME composition and text inputs for plain keys', () => {
  assert.equal(resolveGlobalShortcut({ key: 'k', metaKey: true, isComposing: true }), null);
  assert.equal(resolveGlobalShortcut({ key: '?', inTextInput: false } as never, { inTextInput: false }), 'shortcuts_help');
  assert.equal(resolveGlobalShortcut({ key: '?' }, { inTextInput: true }), null);
  assert.equal(resolveGlobalShortcut({ key: '1', metaKey: false }, { inTextInput: false }), null);
});
