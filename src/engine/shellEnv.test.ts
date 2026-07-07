import test from 'node:test';
import assert from 'node:assert/strict';
import { isDesktopShell, resolveShowWallpaper } from './shellEnv';

test('isDesktopShell returns false in standard browser preview and true for ?desktop=1 or WebKit shell', () => {
  assert.equal(isDesktopShell({ search: '', hasWebKitMessageHandlers: false }), false);
  assert.equal(isDesktopShell({ search: '?desktop=1', hasWebKitMessageHandlers: false }), true);
  assert.equal(isDesktopShell({ search: '', hasWebKitMessageHandlers: true }), true);
  assert.equal(isDesktopShell({ search: '?desktop=0', hasWebKitMessageHandlers: true }), false);
});

test('resolveShowWallpaper hides floral backdrop in desktop shell and shows it in browser/debug previews', () => {
  // Standard browser preview -> shows floral wallpaper
  assert.equal(resolveShowWallpaper({ search: '', hasWebKitMessageHandlers: false }), true);

  // Explicit ?desktop=1 -> transparent desktop mode (no wallpaper)
  assert.equal(resolveShowWallpaper({ search: '?desktop=1', hasWebKitMessageHandlers: false }), false);

  // Native WebKit wrapper -> transparent desktop mode by default
  assert.equal(resolveShowWallpaper({ search: '', hasWebKitMessageHandlers: true }), false);

  // Debug preview (?debug=1) -> shows floral wallpaper stage unless ?desktop=1 overrides
  assert.equal(resolveShowWallpaper({ search: '?debug=1', hasWebKitMessageHandlers: false }), true);
  assert.equal(resolveShowWallpaper({ search: '?debug=1', hasWebKitMessageHandlers: true }), true);
  assert.equal(resolveShowWallpaper({ search: '?desktop=1&debug=1', hasWebKitMessageHandlers: false }), false);

  // Explicit ?wallpaper=0/1 wins cleanly
  assert.equal(resolveShowWallpaper({ search: '?wallpaper=0', hasWebKitMessageHandlers: false }), false);
  assert.equal(resolveShowWallpaper({ search: '?desktop=1&wallpaper=1', hasWebKitMessageHandlers: true }), true);
});
