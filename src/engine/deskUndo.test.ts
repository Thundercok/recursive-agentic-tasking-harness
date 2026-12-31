import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deskRedoStep,
  deskUndoStep,
  emptyDeskUndo,
  newestDeskStep,
  recordAction,
  recordOverlayChange,
  undoBarrier,
  withoutDeskStep,
  type DeskUndoHistory,
} from './deskUndo';

/** A Desk in miniature: a graph overlay (a title) and the server's bin, changed as the workspace changes them. */
function desk() {
  const d = { overlay: 'old title', binned: new Set<string>(), h: emptyDeskUndo<string>() as DeskUndoHistory<string> };
  const rename = (t: string) => {
    d.h = recordOverlayChange(d.h, d.overlay);
    d.overlay = t;
  };
  const bin = (key: string) => {
    d.binned.add(key);
    d.h = recordAction(d.h, { label: key, undo: () => d.binned.delete(key), redo: () => d.binned.add(key) });
  };
  const run = (step: ReturnType<typeof deskUndoStep<string>>) => {
    if (!step) return false;
    d.h = step.history;
    if (step.effect.kind === 'overlay') d.overlay = step.effect.overlay;
    else step.effect.run();
    return true;
  };
  return { d, rename, bin, undo: () => run(deskUndoStep(d.h, d.overlay)), redo: () => run(deskRedoStep(d.h, d.overlay)) };
}

test('Cmd+Z right after a Bin unbins it, and leaves the older rename alone until the next Cmd+Z', () => {
  const { d, rename, bin, undo } = desk();
  rename('new title');
  bin('worknode:app:c1');
  assert.equal(undo(), true);
  assert.deepEqual([d.overlay, [...d.binned]], ['new title', []]);
  assert.equal(undo(), true);
  assert.equal(d.overlay, 'old title');
  assert.equal(undo(), false);
});

test('redo comes forward in the same order, through overlay steps and actions', () => {
  const { d, rename, bin, undo, redo } = desk();
  rename('new title');
  bin('k');
  undo();
  undo();
  assert.equal(redo(), true);
  assert.deepEqual([d.overlay, [...d.binned]], ['new title', []]);
  assert.equal(redo(), true);
  assert.deepEqual([...d.binned], ['k']);
  assert.equal(redo(), false);
});

test('after a change that cannot be undone, Cmd+Z does not reach past it to an older change', () => {
  const { d, rename, undo } = desk();
  rename('new title');
  d.overlay = 'a turn was sent';
  d.h = undoBarrier(d.h);
  assert.equal(undo(), false);
  assert.equal(d.overlay, 'a turn was sent');
});

test('an action with no redo ends what can be redone, so a redo never skips it', () => {
  const { d, rename, undo, redo } = desk();
  rename('new title');
  let unbinned = 0;
  d.h = recordAction(d.h, { label: 'Delete', undo: () => (unbinned += 1) });
  undo();
  assert.equal(unbinned, 1);
  assert.equal(redo(), false);
  assert.equal(undo(), true);
  assert.equal(d.overlay, 'old title');
});

test("a toast's Undo of a change that is no longer the newest takes just that one off the stack", () => {
  const { d, rename, bin, undo } = desk();
  bin('k');
  const binStep = newestDeskStep(d.h);
  rename('new title');
  assert.ok(binStep && binStep.kind === 'action');
  d.h = withoutDeskStep(d.h, binStep);
  binStep.undo();
  assert.deepEqual([...d.binned], []);
  assert.equal(undo(), true);
  assert.equal(d.overlay, 'old title');
  assert.equal(undo(), false);
});
