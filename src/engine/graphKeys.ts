/**
 * Keys that act on the chat graph itself, outside text inputs:
 * Cmd/Ctrl+Z undo, Shift+Cmd/Ctrl+Z redo, a number key answers a needs-you chat with that choice,
 * Delete/Backspace moves the selected chat to the Trash, ⌥N untangles the graph.
 * Pure, so the Web Desk's keydown handler only carries out what this returns.
 */

export interface GraphKeyEventLike {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

export interface GraphKeyNode {
  id: string;
  status: string;
  quickActions?: readonly { key: string; prompt: string }[];
  isCollapsedStack?: boolean;
}

export interface GraphKeyContext {
  /** Focus is in an input, textarea, select or contenteditable: the key belongs to the text. */
  inTextInput: boolean;
  /** Chats selected on the map. */
  selected: readonly GraphKeyNode[];
  /** The needs-you chat whose numbered answers the dock shows, if any. */
  answering: GraphKeyNode | null;
  /** The project's home chat cannot be trashed (its menu has no Move to Trash either). */
  homeId?: string | null;
}

export type GraphKeyAction =
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'answer'; nodeId: string; prompt: string }
  | { kind: 'trash'; nodeId: string }
  | { kind: 'untangle' };

export function resolveGraphKey(e: GraphKeyEventLike, ctx: GraphKeyContext): GraphKeyAction | null {
  if (ctx.inTextInput) return null; // the text field's own undo, ñ, digits and Backspace

  const mod = Boolean(e.metaKey || e.ctrlKey);

  if (mod && !e.altKey && e.key.toLowerCase() === 'z') {
    return e.shiftKey ? { kind: 'redo' } : { kind: 'undo' };
  }

  // e.code, not e.key: on a Mac ⌥N is a dead key and e.key is "Dead" or "˜"
  if (e.altKey && !mod && !e.shiftKey && e.code === 'KeyN') {
    return { kind: 'untangle' };
  }

  if (mod || e.altKey) return null;

  if (/^[0-9]$/.test(e.key)) {
    const node = ctx.answering;
    if (!node || node.status !== 'needs_you') return null;
    const match = (node.quickActions ?? []).find((a) => a.key === e.key);
    return match ? { kind: 'answer', nodeId: node.id, prompt: match.prompt } : null;
  }

  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (ctx.selected.length !== 1) return null;
    const node = ctx.selected[0];
    if (node.isCollapsedStack || (ctx.homeId && node.id === ctx.homeId)) return null;
    return { kind: 'trash', nodeId: node.id };
  }

  return null;
}
