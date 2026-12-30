import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveGraphKey, type GraphKeyContext, type GraphKeyNode } from './graphKeys';

const asking: GraphKeyNode = {
  id: 'n1',
  status: 'needs_you',
  quickActions: [
    { key: '1', prompt: 'Yes, go on' },
    { key: '2', prompt: 'No, stop' },
  ],
};
const plain: GraphKeyNode = { id: 'n2', status: 'done' };
const ctx = (over: Partial<GraphKeyContext> = {}): GraphKeyContext => ({
  inTextInput: false,
  selected: [],
  answering: null,
  homeId: null,
  ...over,
});

test('Cmd+Z and Ctrl+Z undo, with Shift they redo', () => {
  assert.deepEqual(resolveGraphKey({ key: 'z', metaKey: true }, ctx()), { kind: 'undo' });
  assert.deepEqual(resolveGraphKey({ key: 'z', ctrlKey: true }, ctx()), { kind: 'undo' });
  assert.deepEqual(resolveGraphKey({ key: 'Z', metaKey: true, shiftKey: true }, ctx()), { kind: 'redo' });
  assert.deepEqual(resolveGraphKey({ key: 'z', ctrlKey: true, shiftKey: true }, ctx()), { kind: 'redo' });
  assert.equal(resolveGraphKey({ key: 'z' }, ctx()), null);
  assert.equal(resolveGraphKey({ key: 'z', metaKey: true, altKey: true }, ctx()), null);
});

test('no graph key acts while typing in a text field', () => {
  const typing = ctx({ inTextInput: true, selected: [plain], answering: asking });
  assert.equal(resolveGraphKey({ key: 'z', metaKey: true }, typing), null);
  assert.equal(resolveGraphKey({ key: '1' }, typing), null);
  assert.equal(resolveGraphKey({ key: 'Backspace' }, typing), null);
  assert.equal(resolveGraphKey({ key: 'Dead', code: 'KeyN', altKey: true }, typing), null);
});

test('a number key answers the needs-you chat with the choice of that number', () => {
  assert.deepEqual(resolveGraphKey({ key: '2' }, ctx({ selected: [asking], answering: asking })), {
    kind: 'answer',
    nodeId: 'n1',
    prompt: 'No, stop',
  });
  assert.equal(resolveGraphKey({ key: '3' }, ctx({ answering: asking })), null, 'no choice 3');
  assert.equal(resolveGraphKey({ key: '1' }, ctx({ selected: [plain] })), null, 'nothing is asking');
  assert.equal(resolveGraphKey({ key: '1', metaKey: true }, ctx({ answering: asking })), null, 'Cmd+1 switches view');
  assert.equal(resolveGraphKey({ key: '1', altKey: true }, ctx({ answering: asking })), null);
  assert.equal(
    resolveGraphKey({ key: '1' }, ctx({ answering: { ...asking, status: 'running' } })),
    null,
    'an answered chat is no longer asking'
  );
});

test('Delete and Backspace move the one selected chat to the Trash', () => {
  assert.deepEqual(resolveGraphKey({ key: 'Delete' }, ctx({ selected: [plain] })), { kind: 'trash', nodeId: 'n2' });
  assert.deepEqual(resolveGraphKey({ key: 'Backspace' }, ctx({ selected: [plain] })), { kind: 'trash', nodeId: 'n2' });
  assert.equal(resolveGraphKey({ key: 'Delete' }, ctx()), null, 'nothing selected');
  assert.equal(resolveGraphKey({ key: 'Delete' }, ctx({ selected: [plain, asking] })), null, 'two selected');
  assert.equal(
    resolveGraphKey({ key: 'Delete' }, ctx({ selected: [{ ...plain, isCollapsedStack: true }] })),
    null,
    'a collapsed stack is not one chat'
  );
  assert.equal(resolveGraphKey({ key: 'Delete' }, ctx({ selected: [plain], homeId: 'n2' })), null, 'home chat');
});

test('⌥N untangles by the physical key, whatever character the layout makes', () => {
  assert.deepEqual(resolveGraphKey({ key: 'Dead', code: 'KeyN', altKey: true }, ctx()), { kind: 'untangle' });
  assert.deepEqual(resolveGraphKey({ key: 'ñ', code: 'KeyN', altKey: true }, ctx()), { kind: 'untangle' });
  assert.equal(resolveGraphKey({ key: 'n', code: 'KeyN' }, ctx()), null);
  assert.equal(resolveGraphKey({ key: 'n', code: 'KeyN', altKey: true, shiftKey: true }, ctx()), null);
  assert.equal(resolveGraphKey({ key: 'n', code: 'KeyN', altKey: true, metaKey: true }, ctx()), null);
});
