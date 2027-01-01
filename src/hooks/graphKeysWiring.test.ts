import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const workspace = fs.readFileSync(path.join(root, 'components', 'WorkGraphWorkspace.tsx'), 'utf8');

function keydownHandler(): string {
  const start = workspace.indexOf('const onKeyDown = (e: KeyboardEvent)');
  assert.ok(start !== -1, 'the workspace has a global keydown handler');
  const end = workspace.indexOf("window.addEventListener('keydown', onKeyDown)", start);
  return workspace.slice(start, end);
}

test('the global keydown handler carries out the graph keys (undo, redo, answer, trash, untangle)', () => {
  const body = keydownHandler();
  assert.match(body, /resolveGraphKey\(/);
  for (const kind of ['undo', 'redo', 'answer', 'trash', 'untangle']) {
    assert.match(body, new RegExp(`'${kind}'`), `handles ${kind}`);
  }
  // Delete goes through the same confirm + Trash path as the menu's "Move to Trash…"
  assert.match(body, /hardDeleteNode\(/);
  assert.match(body, /handleOpenUntanglePreview\(/);
  assert.doesNotMatch(body, /handleUntangleGraph\(/, 'preview before replacing the draft');
  assert.match(workspace, /handleUntangleGraph\(\);[^<]*>Load draft/);
  assert.match(body, /handleResolveNeedsYou\(/);
  // The earlier guards stay first
  assert.ok(body.indexOf('e.defaultPrevented || e.isComposing') < body.indexOf('resolveGraphKey('));
});

test('commitOverlay records undo and saves outside a React state updater (StrictMode runs updaters twice)', () => {
  const start = workspace.indexOf('const commitOverlay = useCallback(');
  assert.ok(start !== -1);
  const end = workspace.indexOf('\n  );\n', start);
  assert.ok(end !== -1);
  const body = workspace.slice(start, end);
  assert.doesNotMatch(body, /setOverlay\(\s*\(prev\)/, 'no updater function');
  assert.match(body, /recordOverlayChange\(/);
});
