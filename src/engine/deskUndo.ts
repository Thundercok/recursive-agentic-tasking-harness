/**
 * The Desk's one undo stack (Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, /rewind, a toast's Undo). A step is either a change to
 * the graph overlay, kept as the overlay before it, or a change made elsewhere (Bin and Shelve on the server's
 * archive, Delete's move to the Trash), kept as what undoes it and what does it again.
 *
 * Cmd+Z always undoes the newest change. A change that cannot be undone (a turn sent, a project removed) is a
 * barrier: nothing before it can be undone or redone, so Cmd+Z never skips over it to undo an older one.
 * Pure: every call returns a new history; callers keep it in a ref, outside React state updaters.
 */
import { emptyUndoHistory, recordUndo, type UndoHistory } from './undoHistory';

export interface DeskUndoAction {
  kind: 'action';
  /** What the change was, for the toast ("Unbinned "Fix the view"."). */
  label: string;
  undo: () => void;
  /** Does it again; none when it cannot be done again, and then nothing undone before it can be redone either. */
  redo?: () => void;
}

export type DeskUndoEntry<O> = { kind: 'overlay'; overlay: O } | DeskUndoAction;

export type DeskUndoHistory<O> = UndoHistory<DeskUndoEntry<O>>;

export function emptyDeskUndo<O>(): DeskUndoHistory<O> {
  return emptyUndoHistory<DeskUndoEntry<O>>();
}

/** An overlay change on top of `before`. */
export function recordOverlayChange<O>(history: DeskUndoHistory<O>, before: O): DeskUndoHistory<O> {
  return recordUndo(history, { kind: 'overlay', overlay: before });
}

/** A change made elsewhere, with what undoes it. */
export function recordAction<O>(history: DeskUndoHistory<O>, action: Omit<DeskUndoAction, 'kind'>): DeskUndoHistory<O> {
  return recordUndo(history, { kind: 'action', ...action });
}

/** A change that cannot be undone was made: nothing before it can be undone or redone any more. */
export function undoBarrier<O>(_history: DeskUndoHistory<O>): DeskUndoHistory<O> {
  return emptyDeskUndo<O>();
}

/** What a step does: put an overlay back, or run an action's undo or redo. */
export type DeskUndoEffect<O> = { kind: 'overlay'; overlay: O } | { kind: 'action'; run: () => void; label: string };

/** Step back from `current` (the overlay now); null when there is nothing to undo. */
export function deskUndoStep<O>(
  history: DeskUndoHistory<O>,
  current: O
): { history: DeskUndoHistory<O>; effect: DeskUndoEffect<O> } | null {
  const top = history.past[history.past.length - 1];
  if (!top) return null;
  const past = history.past.slice(0, -1);
  if (top.kind === 'overlay') {
    return {
      history: { past, future: [...history.future, { kind: 'overlay', overlay: current }] },
      effect: { kind: 'overlay', overlay: top.overlay },
    };
  }
  // An action that cannot be done again ends what can be redone: a redo past it would skip it
  return {
    history: { past, future: top.redo ? [...history.future, top] : [] },
    effect: { kind: 'action', run: top.undo, label: top.label },
  };
}

/** Step forward again from `current`; null when there is nothing to redo. */
export function deskRedoStep<O>(
  history: DeskUndoHistory<O>,
  current: O
): { history: DeskUndoHistory<O>; effect: DeskUndoEffect<O> } | null {
  const top = history.future[history.future.length - 1];
  if (!top) return null;
  const future = history.future.slice(0, -1);
  if (top.kind === 'overlay') {
    return {
      history: { past: [...history.past, { kind: 'overlay', overlay: current }], future },
      effect: { kind: 'overlay', overlay: top.overlay },
    };
  }
  if (!top.redo) return null; // never kept: an undo of it ends what can be redone
  return { history: { past: [...history.past, top], future }, effect: { kind: 'action', run: top.redo, label: top.label } };
}

/** The newest step, if any (what a toast's Undo checks it still is). */
export function newestDeskStep<O>(history: DeskUndoHistory<O>): DeskUndoEntry<O> | undefined {
  return history.past[history.past.length - 1];
}

/** The history without `entry`: a toast's Undo of a change that is no longer the newest one undoes just that one. */
export function withoutDeskStep<O>(history: DeskUndoHistory<O>, entry: DeskUndoEntry<O>): DeskUndoHistory<O> {
  return { past: history.past.filter((e) => e !== entry), future: history.future };
}
