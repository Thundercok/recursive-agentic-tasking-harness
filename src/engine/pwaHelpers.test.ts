import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isAppleTouchDevice,
  isRunningStandalone,
  readKeepAwakePref,
  shouldHoldWakeLock,
  writeKeepAwakePref,
} from './pwaHelpers.ts';

test('isAppleTouchDevice detects iOS and iPadOS 13+ Macintosh desktop-mode UA', () => {
  assert.equal(isAppleTouchDevice({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)' }), true);
  assert.equal(isAppleTouchDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }), true);
  assert.equal(
    isAppleTouchDevice({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    }),
    true
  );
  assert.equal(
    isAppleTouchDevice({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 0,
    }),
    false
  );
  assert.equal(
    isAppleTouchDevice({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel Tablet)',
      platform: 'Linux armv81',
      maxTouchPoints: 10,
    }),
    false
  );
});

test('isRunningStandalone checks display-mode and Safari navigator.standalone', () => {
  assert.equal(isRunningStandalone({ matchMediaStandalone: true }), true);
  assert.equal(isRunningStandalone({ navigatorStandalone: true }), true);
  assert.equal(isRunningStandalone({ matchMediaStandalone: false, navigatorStandalone: false }), false);
});

test('keepAwake preference defaults true and round-trips through storage', () => {
  const map = new Map<string, string>();
  const store = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
  assert.equal(readKeepAwakePref(store), true);
  writeKeepAwakePref(false, store);
  assert.equal(readKeepAwakePref(store), false);
  writeKeepAwakePref(true, store);
  assert.equal(readKeepAwakePref(store), true);
});

test('shouldHoldWakeLock activates only for visible Supervise Mode with active run and pref enabled', () => {
  assert.equal(
    shouldHoldWakeLock({
      superviseMode: true,
      keepAwakeEnabled: true,
      hasActiveRun: true,
      documentHidden: false,
    }),
    true
  );
  assert.equal(
    shouldHoldWakeLock({
      superviseMode: false,
      keepAwakeEnabled: true,
      hasActiveRun: true,
      documentHidden: false,
    }),
    false
  );
  assert.equal(
    shouldHoldWakeLock({
      superviseMode: true,
      keepAwakeEnabled: false,
      hasActiveRun: true,
      documentHidden: false,
    }),
    false
  );
  assert.equal(
    shouldHoldWakeLock({
      superviseMode: true,
      keepAwakeEnabled: true,
      hasActiveRun: false,
      documentHidden: false,
    }),
    false
  );
  assert.equal(
    shouldHoldWakeLock({
      superviseMode: true,
      keepAwakeEnabled: true,
      hasActiveRun: true,
      documentHidden: true,
    }),
    false
  );
});
