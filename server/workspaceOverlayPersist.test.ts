import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readWorkspaceFile } from './localStore.ts';

// The Web Desk saves the work graph overlay (node positions, user-added steps and links) in the PUT /api/workspace
// body (src/engine/workspaceSync.ts buildWorkspaceBundle), but normalizeWorkspacePayload keeps only a fixed list of
// keys, so the overlay never reaches .rat_workspace.json and another device (phone over Tailscale) never sees it.
for (const version of [2, 3]) test(`the work graph overlay (version ${version}) in a saved workspace file is read back`, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rat-ws-overlay-'));
  try {
    const file = path.join(dir, '.rat_workspace.json');
    const overlay = {
      version,
      addedNodes: [],
      addedEdges: [{ fromId: 'a', toId: 'b' }],
      nodePatches: {},
      positions: { a: { x: 10, y: 20 } },
    };
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        updatedAt: '2026-12-27T00:00:00.000Z',
        projects: [{ id: 'p' }],
        activeProjectId: 'p',
        conversations: [{ id: 'c', projectId: 'p', messages: [] }],
        activeConversationId: 'c',
        notes: [],
        enabledToolIds: ['documents'],
        workGraphOverlay: overlay,
      })
    );
    const read = readWorkspaceFile(file) as unknown as Record<string, unknown> | null;
    assert.ok(read);
    assert.deepEqual(read.workGraphOverlay, overlay, 'workGraphOverlay was dropped by the server-side normalizer');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
