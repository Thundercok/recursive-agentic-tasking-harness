import test from 'node:test';
import assert from 'node:assert/strict';
import { ESCAPE_PRIORITY, EscapeStackController } from './escapeStack';

test('EscapeStackController returns false when empty', () => {
  const stack = new EscapeStackController();
  assert.equal(stack.dispatchTop(), false);
  assert.equal(stack.size, 0);
});

test('EscapeStackController dismisses highest priority layer regardless of registration order', () => {
  const stack = new EscapeStackController();
  const closed: string[] = [];

  stack.register(ESCAPE_PRIORITY.contextMenu, () => closed.push('menu'));
  stack.register(ESCAPE_PRIORITY.fieldNoteDrawer, () => closed.push('docs'));
  stack.register(ESCAPE_PRIORITY.artifactViewer, () => closed.push('viewer'));

  assert.equal(stack.dispatchTop(), true);
  assert.deepEqual(closed, ['menu']);
});

test('EscapeStackController breaks equal-priority ties by LIFO order', () => {
  const stack = new EscapeStackController();
  const closed: string[] = [];

  const offA = stack.register(ESCAPE_PRIORITY.dockPanel, () => closed.push('first'));
  const offB = stack.register(ESCAPE_PRIORITY.dockPanel, () => closed.push('second'));

  assert.equal(stack.dispatchTop(), true);
  assert.deepEqual(closed, ['second']);

  offB();
  assert.equal(stack.dispatchTop(), true);
  assert.deepEqual(closed, ['second', 'first']);

  offA();
  assert.equal(stack.dispatchTop(), false);
});

test('EscapeStackController unregister removes the exact layer cleanly', () => {
  const stack = new EscapeStackController();
  const closed: string[] = [];

  const offDocs = stack.register(ESCAPE_PRIORITY.fieldNoteDrawer, () => closed.push('docs'));
  const offMenu = stack.register(ESCAPE_PRIORITY.contextMenu, () => closed.push('menu'));

  offMenu();
  assert.equal(stack.size, 1);
  assert.equal(stack.dispatchTop(), true);
  assert.deepEqual(closed, ['docs']);
  offDocs();
  assert.equal(stack.size, 0);
});

test('Escape closes mobile navigation before an underlying chat inspector or archive', () => {
  const stack = new EscapeStackController();
  const closed: string[] = [];
  stack.register(ESCAPE_PRIORITY.mobileRail, () => closed.push('sidebar'));
  stack.register(ESCAPE_PRIORITY.inspectorDrawer, () => closed.push('inspector'));
  stack.register(ESCAPE_PRIORITY.pastChat, () => closed.push('archive'));
  assert.ok(stack.dispatchTop());
  assert.deepEqual(closed, ['sidebar']);
});
