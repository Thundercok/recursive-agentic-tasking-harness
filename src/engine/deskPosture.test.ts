import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getPostureLabel,
  normalizeDeskPosture,
  stepDeskPosture,
} from './deskPosture';

test('normalizeDeskPosture restores valid 3-state modes and migrates legacy expanded booleans', () => {
  assert.deepEqual(normalizeDeskPosture({ mode: 'sheet', sidebarOpen: false }), {
    mode: 'sheet',
    sidebarOpen: false,
  });
  assert.deepEqual(normalizeDeskPosture({ expanded: true, sidebarOpen: true }), {
    mode: 'workbench',
    sidebarOpen: true,
  });
  assert.deepEqual(normalizeDeskPosture({ expanded: false, sidebarOpen: false }), {
    mode: 'companion',
    sidebarOpen: false,
  });
  assert.deepEqual(normalizeDeskPosture(null), {
    mode: 'companion',
    sidebarOpen: true,
  });
});

test('stepDeskPosture moves cleanly across Ask -> Sheet -> Full and back', () => {
  assert.equal(stepDeskPosture('companion', 'expand'), 'sheet');
  assert.equal(stepDeskPosture('sheet', 'expand'), 'workbench');
  assert.equal(stepDeskPosture('workbench', 'expand'), 'workbench');

  assert.equal(stepDeskPosture('workbench', 'fold'), 'sheet');
  assert.equal(stepDeskPosture('sheet', 'fold'), 'companion');
  assert.equal(stepDeskPosture('companion', 'fold'), 'companion');

  assert.equal(getPostureLabel('companion'), 'Ask');
  assert.equal(getPostureLabel('sheet'), 'Sheet');
  assert.equal(getPostureLabel('workbench'), 'Full');
});
