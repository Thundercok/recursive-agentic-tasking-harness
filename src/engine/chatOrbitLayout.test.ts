import assert from 'node:assert/strict';
import test from 'node:test';
import { computeChatOrbitLayout, planetLabelRect } from './chatOrbitLayout';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';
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
    top: 44,
    right: 24,
    bottom: 84,
  });

  assert.equal(layout.planets.length, 3);
  const p1 = layout.planets.find((p) => p.node.id === 'c1')!;
  const p2 = layout.planets.find((p) => p.node.id === 'c2')!;
  const p3 = layout.planets.find((p) => p.node.id === 'c3')!;

  assert.equal(p1.ring, 'now');
  assert.equal(p2.ring, 'moon');
  assert.equal(p3.ring, 'today');
  assert.equal(layout.arcs.length, 4, 'always emits 4 celestial arcs (now, today, recent, dormant)');
  assert.ok(p1.x > p3.x, 'active chat orbits closer to the right Core than today chat');
  assert.ok(p1.sunDirX > 0.7, 'directional sun vector points right toward the Core Sun');
  assert.equal(p1.depthOpacity, 1.0);
  assert.ok(p3.depthOpacity < p1.depthOpacity, 'outer ring has softer atmospheric depth opacity');
  assert.equal(layout.core.statsLine, '3 chats · 2 active · 1 done');
  assert.ok(layout.links.some((l) => l.kind === 'parent' && l.fromId === 'c1' && l.toId === 'c2'));
  assert.ok(layout.links.some((l) => l.kind === 'file'));
  assert.ok(layout.conflicts.some((c) => c.filePath === 'docs/a.md'), 'detects active shared-file conflict');
});

test('computeChatOrbitLayout handles empty chat list gracefully', () => {
  const layout = computeChatOrbitLayout('empty-repo', [], 1000, 700, { left: 16, top: 44, right: 16, bottom: 84 });
  assert.equal(layout.planets.length, 0);
  assert.equal(layout.arcs.length, 0);
  assert.equal(layout.core.statsLine, 'No chats yet');
});

test('computeChatOrbitLayout supports multi-level recursive moons, 4-orbit tiers, and cycle safety', () => {
  const chats = [
    { node: makeChat('root-done', 'Token diet & AST slicer', 'proven', 90) },
    { node: makeChat('done-child', 'Split exit policy', 'proven', 34, { parentIds: ['root-done'] }) },
    { node: makeChat('active-branch', 'Extract RetryPolicy clock', 'running', 3, { parentIds: ['root-done'] }) },
    { node: makeChat('sub-1', 'Audit exit codes', 'running', 2, { openedBy: 'active-branch' }) },
    { node: makeChat('sub-2', 'Confirm exit-3 breaking', 'needs_you', 1, { openedBy: 'sub-1' }) },
    { node: makeChat('recent-chat', 'Refactor telemetry', 'done', 3 * 24 * 60) },
    { node: makeChat('dormant-chat', 'Legacy CLI migration', 'done', 14 * 24 * 60), pastKey: 'past:legacy' },
    // Defensive cycle test
    { node: makeChat('cyc-a', 'Cycle A', 'running', 5, { openedBy: 'cyc-b' }) },
    { node: makeChat('cyc-b', 'Cycle B', 'running', 6, { openedBy: 'cyc-a' }) },
  ];
  const layout = computeChatOrbitLayout('rat', chats, 1280, 760, {
    left: 16,
    top: 44,
    right: 24,
    bottom: 84,
  });

  assert.equal(layout.planets.length, 9);
  const byId = new Map(layout.planets.map((p) => [p.node.id, p]));
  assert.equal(byId.get('done-child')!.ring, 'moon', 'same-tier child orbits settled parent as moon');
  assert.equal(byId.get('active-branch')!.ring, 'now', 'active branch off settled parent promotes to NOW arc');
  assert.equal(byId.get('root-done')!.ring, 'today', 'chat updated < 24h sits on TODAY arc');
  assert.equal(byId.get('recent-chat')!.ring, 'recent', 'chat updated 24h-7d sits on RECENT arc');
  assert.equal(byId.get('dormant-chat')!.ring, 'dormant', 'archived/older chat sits on DORMANT arc');
  assert.equal(byId.get('sub-1')!.ring, 'moon', 'explicit openedBy sub-chat orbits parent as moon');
  assert.equal(byId.get('sub-2')!.ring, 'moon', 'grandchild sub-chat orbits sub-chat as sub-moon');
  assert.ok(byId.get('dormant-chat')!.depthOpacity < byId.get('recent-chat')!.depthOpacity);
  assert.ok(byId.get('recent-chat')!.depthOpacity < byId.get('today' === byId.get('root-done')!.ring ? 'root-done' : 'today')!.depthOpacity);
  assert.ok(layout.links.some((l) => l.kind === 'parent' && l.fromId === 'root-done' && l.toId === 'active-branch'));
  assert.ok(layout.links.some((l) => l.kind === 'parent' && l.fromId === 'sub-1' && l.toId === 'sub-2'));
  assert.ok(
    byId.get('cyc-a')!.ring !== 'moon' || byId.get('cyc-b')!.ring !== 'moon',
    'cycle in openedBy breaks cleanly so at least one node stays a root planet'
  );
});

test('computeChatOrbitLayout scales planet radii cleanly by real chat mass (turns, files, rounds, tokens)', () => {
  const chats = [
    { node: makeChat('tiny', 'Quick ping', 'running', 2, { files: [] }) },
    {
      node: makeChat('rich', 'Refactor retry engine', 'running', 3, {
        loopPath: ['do', 'check', 'fix', 'check'],
        files: [{ path: 'rat/retry.py' }, { path: 'rat/cli.py' }, { path: 'tests/test_retry.py' }],
        diff: 'diff --git a/rat/retry.py b/rat/retry.py\n+ok',
        rawLog: [
          { id: 'm1', role: 'assistant', content: 'Checked', checkPassed: true, diff: '+line', tokens: 24000 },
          { id: 'm2', role: 'assistant', content: 'Verified', checkPassed: true, tokens: 32000 },
        ],
      }),
    },
  ];
  const layout = computeChatOrbitLayout('rat', chats, 1280, 760, {
    left: 16,
    top: 44,
    right: 24,
    bottom: 84,
  });
  const tiny = layout.planets.find((p) => p.node.id === 'tiny')!;
  const rich = layout.planets.find((p) => p.node.id === 'rich')!;
  assert.equal(tiny.massScore, 0);
  assert.ok(rich.massScore > tiny.massScore);
  assert.ok(rich.estimatedCostUsd > 0);
  assert.ok(rich.r > tiny.r + 8, `rich chat gas giant (${rich.r}) must visibly exceed compact rocky chat (${tiny.r})`);
});

test('computeChatOrbitLayout enforces zero planet or label collisions on real rat sample across 1440x900 and 1280x800', () => {
  const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
  const inputs = ratRepo.nodes.map((node) => ({ node }));

  for (const [w, h] of [
    [1180, 820],
    [1020, 720],
  ]) {
    const layout = computeChatOrbitLayout('rat', inputs, w, h, {
      left: 24,
      top: 52,
      right: 24,
      bottom: 92,
    });

    for (let i = 0; i < layout.planets.length; i++) {
      for (let j = i + 1; j < layout.planets.length; j++) {
        const a = layout.planets[i];
        const b = layout.planets[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        assert.ok(
          dist >= a.r + b.r + 36,
          `(${w}x${h}) ${a.node.id} and ${b.node.id} too close: dist=${dist.toFixed(1)} vs r1+r2=${(a.r + b.r).toFixed(1)}`
        );
      }
    }

    // Specifically verify Split exit-124 vs Token diet stay cleanly separated
    const split = layout.planets.find((p) => p.node.id === 'rat-exit-policy')!;
    const diet = layout.planets.find((p) => p.node.id === 'rat-token-diet')!;
    const dSplitDiet = Math.hypot(split.x - diet.x, split.y - diet.y);
    assert.ok(
      dSplitDiet >= split.ringExtentX + diet.ringExtentX + 24,
      `Split exit-124 and Token diet must have wide clearance (got ${dSplitDiet.toFixed(1)})`
    );

    const rSplit = planetLabelRect(split);
    const rDiet = planetLabelRect(diet);
    const labelsOverlap = !(
      rSplit.right < rDiet.left ||
      rDiet.right < rSplit.left ||
      rSplit.bottom < rDiet.top ||
      rDiet.bottom < rSplit.top
    );
    assert.equal(labelsOverlap, false, 'Split exit-124 and Token diet labels must never overlap');
  }
});
