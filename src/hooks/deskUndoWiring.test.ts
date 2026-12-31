import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ws = fs.readFileSync(path.join(import.meta.dirname, '../components/WorkGraphWorkspace.tsx'), 'utf8');
const nav = fs.readFileSync(path.join(import.meta.dirname, 'useWorkspaceTreeNav.ts'), 'utf8');

/** The body of `const <name> = useCallback(` in the workspace, up to the next callback. */
function callback(name: string): string {
  const start = ws.indexOf(`const ${name} = useCallback(`);
  assert.notEqual(start, -1, `${name} is a callback in WorkGraphWorkspace.tsx`);
  const end = ws.indexOf('useCallback(', start + 30);
  return ws.slice(start, end === -1 ? undefined : end);
}

test('Bin and Shelve go on the undo stack with what puts them back, and their toasts offer Undo', () => {
  const bin = callback('handleBinNode');
  assert.match(bin, /inverse: \{ action: 'unbin', key \}/);
  assert.match(bin, /showToast\(`Binned "\$\{node\.title\}"\.`, \{ onUndo \}\)/);
  const shelve = callback('handleShelveNode');
  assert.match(shelve, /inverse: \{ key, visibility: 'active' \}/);
  assert.match(shelve, /\{ onUndo \}/);
  assert.match(ws, /data-testid="past-chat-bin"[\s\S]{0,400}inverse: \{ action: 'unbin', key \}/);
});

test('Delete puts a step on the stack that unbins the chat, which brings its transcript back from the Trash', () => {
  const del = callback('hardDeleteNode');
  assert.match(del, /recordDeskAction\(\{/);
  assert.match(del, /undo: \(\) => void moving\.then\(\(\) => unbinWithToast\(binKey, node\.title\)\)/);
  assert.match(callback('moveNodeToTrash'), /sendArchive\(\{ action: 'bin', key: binKey \}\)/, 'no step of its own');
});

test('a change that is not undoable is a barrier, so Cmd+Z never skips over it to undo an older one', () => {
  assert.match(callback('commitOverlay'), /: undoBarrier\(undoHistoryRef\.current\)/);
  assert.match(callback('mutateArchive'), /if \(!undo\) \{\s+markUndoBarrier\(\);/);
  assert.match(callback('handleUnbinItem'), /markUndoBarrier\(\)/);
  assert.match(nav, /markUndoBarrier\(\); \/\/ Remove project/);
  assert.match(callback('undoLastChange'), /deskUndoStep\(undoHistoryRef\.current, overlayRef\.current\)/);
});
