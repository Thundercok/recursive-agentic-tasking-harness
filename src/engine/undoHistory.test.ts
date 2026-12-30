import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyUndoHistory, lastUndoTarget, recordUndo, redoStep, undoStep, UNDO_LIMIT } from './undoHistory';

test('undo goes back one change at a time and redo comes forward again', () => {
  let h = emptyUndoHistory<string>();
  h = recordUndo(h, 'a'); // a -> b
  h = recordUndo(h, 'b'); // b -> c
  const u1 = undoStep(h, 'c');
  assert.ok(u1);
  assert.equal(u1.value, 'b');
  const u2 = undoStep(u1.history, u1.value);
  assert.ok(u2);
  assert.equal(u2.value, 'a');
  assert.equal(undoStep(u2.history, u2.value), null);
  const r1 = redoStep(u2.history, u2.value);
  assert.ok(r1);
  assert.equal(r1.value, 'b');
  const r2 = redoStep(r1.history, r1.value);
  assert.ok(r2);
  assert.equal(r2.value, 'c');
  assert.equal(redoStep(r2.history, r2.value), null);
});

test('a new change after an undo drops what could be redone', () => {
  let h = recordUndo(emptyUndoHistory<string>(), 'a');
  const u = undoStep(h, 'b');
  assert.ok(u);
  h = recordUndo(u.history, 'a');
  assert.equal(redoStep(h, 'x'), null);
  assert.equal(lastUndoTarget(h), 'a');
});

test('the stack keeps the last UNDO_LIMIT changes only', () => {
  let h = emptyUndoHistory<number>();
  for (let i = 0; i < UNDO_LIMIT + 5; i++) h = recordUndo(h, i);
  assert.equal(h.past.length, UNDO_LIMIT);
  assert.equal(h.past[0], 5);
  assert.equal(lastUndoTarget(h), UNDO_LIMIT + 4);
});

test('history values are never mutated in place', () => {
  const h0 = emptyUndoHistory<string>();
  const h1 = recordUndo(h0, 'a');
  assert.equal(h0.past.length, 0);
  undoStep(h1, 'b');
  assert.deepEqual(h1.past, ['a']);
  assert.deepEqual(h1.future, []);
});
