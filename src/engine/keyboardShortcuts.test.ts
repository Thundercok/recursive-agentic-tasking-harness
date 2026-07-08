import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KEYBOARD_SHORTCUTS,
  filterKeyboardShortcuts,
  groupKeyboardShortcuts,
  isApplePlatform,
  matchShortcutFromKeyEvent,
} from './keyboardShortcuts';

test('filters keyboard shortcuts by category and multi-word query across keys and keywords', () => {
  const all = filterKeyboardShortcuts(KEYBOARD_SHORTCUTS, '', 'all');
  assert.equal(all.length, KEYBOARD_SHORTCUTS.length);

  const navOnly = filterKeyboardShortcuts(KEYBOARD_SHORTCUTS, '', 'navigation');
  assert.ok(navOnly.length >= 5);
  assert.ok(navOnly.every((item) => item.category === 'navigation'));

  const raceMatches = filterKeyboardShortcuts(KEYBOARD_SHORTCUTS, 'race worktree', 'all');
  assert.equal(raceMatches.length, 1);
  assert.equal(raceMatches[0].id, 'agent-race');

  const keySearch = filterKeyboardShortcuts(KEYBOARD_SHORTCUTS, '⌘ /', 'all');
  assert.ok(keySearch.some((item) => item.id === 'nav-shortcuts'));

  const decideSearch = filterKeyboardShortcuts(KEYBOARD_SHORTCUTS, 'recommended', 'decide');
  assert.equal(decideSearch.length, 1);
  assert.equal(decideSearch[0].id, 'decide-quick-pick');
});

test('groups shortcuts cleanly in canonical order and omits empty groups', () => {
  const allGroups = groupKeyboardShortcuts(KEYBOARD_SHORTCUTS);
  assert.deepEqual(
    allGroups.map((g) => g.category),
    ['navigation', 'composer', 'agents', 'decide']
  );

  const filtered = filterKeyboardShortcuts(KEYBOARD_SHORTCUTS, 'inspector', 'all');
  const filteredGroups = groupKeyboardShortcuts(filtered);
  assert.equal(filteredGroups.length, 1);
  assert.equal(filteredGroups[0].category, 'navigation');
});

test('matches live key events accurately for modifier combos, digits, and plain keys', () => {
  assert.equal(
    matchShortcutFromKeyEvent(KEYBOARD_SHORTCUTS, { key: 'k', metaKey: true })?.id,
    'nav-palette'
  );
  assert.equal(
    matchShortcutFromKeyEvent(KEYBOARD_SHORTCUTS, { key: '/', ctrlKey: true })?.id,
    'nav-shortcuts'
  );
  assert.equal(
    matchShortcutFromKeyEvent(KEYBOARD_SHORTCUTS, { key: 'R', metaKey: true, shiftKey: true })?.id,
    'agent-race'
  );
  assert.equal(
    matchShortcutFromKeyEvent(KEYBOARD_SHORTCUTS, { key: 'Tab', shiftKey: true })?.id,
    'agent-mode'
  );
  assert.equal(
    matchShortcutFromKeyEvent(KEYBOARD_SHORTCUTS, { key: '3' })?.id,
    'decide-quick-pick'
  );
  assert.equal(
    matchShortcutFromKeyEvent(KEYBOARD_SHORTCUTS, { key: 'z', altKey: true }),
    null
  );
});

test('detects Apple vs non-Apple platform keycap formatting cleanly', () => {
  assert.equal(isApplePlatform('MacIntel'), true);
  assert.equal(isApplePlatform('Win32'), false);
  assert.equal(isApplePlatform('Linux x86_64'), false);
  assert.equal(isApplePlatform(undefined), true);
});
