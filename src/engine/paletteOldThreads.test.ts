import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPaletteItems, filterPaletteItems } from './commandPalette.ts';
import { createDefaultSnapshot, type WorkspaceConversation } from './workspaceStore.ts';

function items() {
  const snap = createDefaultSnapshot('2026-01-01T00:00:00.000Z');
  const conversations: WorkspaceConversation[] = Array.from({ length: 30 }, (_, i) => ({
    id: `c${i}`,
    projectId: snap.activeProjectId,
    title: i === 0 ? 'Kubernetes ingress debugging' : `Thread ${i}`,
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
    messages: [],
  }));
  return buildPaletteItems({
    projects: snap.projects,
    activeProjectId: snap.activeProjectId,
    conversations,
    activeConversationId: 'c29',
    pinnedLane: 'auto',
    status: null,
    raceMode: false,
    raceLanes: ['claude', 'codex'],
    sheetOpen: false,
    theme: 'light',
    docCount: 0,
    noteCount: 0,
  });
}

test('Jump to Threads finds an older thread by name, not only the 12 most recent', () => {
  const hits = filterPaletteItems(items(), 'kubernetes', 'threads');
  assert.equal(hits[0]?.title, 'Kubernetes ingress debugging');
});

test('with no query the thread list stays short', () => {
  assert.equal(filterPaletteItems(items(), '', 'threads').length, 12);
});
