/**
 * Undo / redo stack for the graph overlay (Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, /rewind, the toast's Undo).
 * Pure: every call returns a new history. Callers keep it in a ref and change it outside React
 * state updaters, so StrictMode's double-run of an updater cannot record one change twice.
 */

export const UNDO_LIMIT = 30;

export interface UndoHistory<T> {
  readonly past: readonly T[];
  readonly future: readonly T[];
}

export function emptyUndoHistory<T>(): UndoHistory<T> {
  return { past: [], future: [] };
}

/** A new change was made on top of `before`: it can be undone, and anything undone before it can no longer be redone. */
export function recordUndo<T>(history: UndoHistory<T>, before: T, limit = UNDO_LIMIT): UndoHistory<T> {
  const past = [...history.past, before];
  return { past: past.length > limit ? past.slice(past.length - limit) : past, future: [] };
}

/** Step back from `current`; null when there is nothing to undo. */
export function undoStep<T>(history: UndoHistory<T>, current: T): { history: UndoHistory<T>; value: T } | null {
  if (history.past.length === 0) return null;
  const value = history.past[history.past.length - 1];
  return { value, history: { past: history.past.slice(0, -1), future: [...history.future, current] } };
}

/** Step forward again from `current`; null when there is nothing to redo. */
export function redoStep<T>(history: UndoHistory<T>, current: T): { history: UndoHistory<T>; value: T } | null {
  if (history.future.length === 0) return null;
  const value = history.future[history.future.length - 1];
  return { value, history: { past: [...history.past, current], future: history.future.slice(0, -1) } };
}

/** The state the latest recorded change started from (what the toast's Undo goes back to), if any. */
export function lastUndoTarget<T>(history: UndoHistory<T>): T | undefined {
  return history.past[history.past.length - 1];
}
