import assert from 'node:assert/strict';
import test from 'node:test';
import { computeChatOrbitLayout } from './chatOrbitLayout';
import type { WorkNode } from './workGraph';

function makeChat(id: string, title: string, status: WorkNode['status'], minsAgo: number, extra: Partial<WorkNode> = {}): WorkNode {
  return {
    id,
    repoId: 'ecp',
    parentIds: [],
    title,
    summary: '',
    status,
    step: 'do',
    agent: 'test',
    files: [],
    updatedMinutesAgo: minsAgo,
    createdOrder: 1,
    ...extra,
  } as WorkNode;
}

test('computeChatOrbitLayout renders only chats with active ring closest to Core and sub-chat moons', () => {
  const chats = [
    { node: makeChat('c1', 'Next steps before submission', 'needs_you', 11, { files: [{ path: 'docs/a.md' }] }) },
    { node: makeChat('c2', 'Sub task for docs', 'running', 2, { openedBy: 'c1', files: [{ path: 'docs/a.md' }] }) },
    { node: makeChat('c3', 'Resume review', 'done', 17) },
  ];
  const layout = computeChatOrbitLayout('embodied-crossmodal-perception', chats, 1280, 760, {
    left: 16,
    top: 52,
    right: 16,
    bottom: 96,
  });

  assert.equal(layout.planets.length, 3);
  assert.equal(layout.counts.running, 1);
  assert.equal(layout.counts.needsYou, 1);
  assert.equal(layout.counts.done, 1);

  const p1 = layout.planets.find((p) => p.node.id === 'c1')!;
  const p2 = layout.planets.find((p) => p.node.id === 'c2')!;
  const p3 = layout.planets.find((p) => p.node.id === 'c3')!;

  assert.equal(p1.ring, 'active');
  assert.equal(p2.ring, 'moon');
  assert.equal(p2.parentChatId, 'c1');
  assert.equal(p3.ring, 'recent');
  assert.ok(p1.x > p3.x, 'active chats orbit closer to the right Core than recent chats');
  assert.ok(layout.links.some((l) => l.kind === 'parent' && l.fromId === 'c1' && l.toId === 'c2'));
  assert.ok(layout.links.some((l) => l.kind === 'file'));
});

test('computeChatOrbitLayout handles empty project cleanly', () => {
  const layout = computeChatOrbitLayout('empty-repo', [], 1000, 680, { left: 16, top: 52, right: 16, bottom: 96 });
  assert.equal(layout.planets.length, 0);
  assert.equal(layout.arcs.length, 0);
  assert.equal(layout.core.statsLine, 'No chats yet');
});
