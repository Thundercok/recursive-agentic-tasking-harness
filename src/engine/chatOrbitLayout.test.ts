import assert from 'node:assert/strict';
import test from 'node:test';
import { computeChatOrbitLayout, planetBodyRect, planetLabelRect, rectsOverlap, ringsPerKind, wrapStats } from './chatOrbitLayout';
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

  assert.equal(p1.ring, 'active');
  assert.equal(p2.ring, 'moon');
  assert.equal(p3.ring, 'recent');
  assert.ok(p1.x > p3.x, 'active chat orbits closer to the right Core than recent chat');
  assert.ok(layout.links.some((l) => l.kind === 'parent' && l.fromId === 'c1' && l.toId === 'c2'));
  assert.ok(layout.links.some((l) => l.kind === 'file'));
  assert.ok(layout.conflicts.some((c) => c.filePath === 'docs/a.md'), 'detects active shared-file conflict');
});

test('computeChatOrbitLayout handles empty chat list gracefully', () => {
  const layout = computeChatOrbitLayout('empty-repo', [], 1000, 700, { left: 16, top: 44, right: 16, bottom: 84 });
  assert.equal(layout.planets.length, 0);
  assert.deepEqual(layout.core.statsLines, ['No chats yet']);
});

test('computeChatOrbitLayout supports multi-level recursive moons, active continuations, and cycle safety', () => {
  const chats = [
    { node: makeChat('root-done', 'Token diet & AST slicer', 'proven', 90) },
    { node: makeChat('done-child', 'Split exit policy', 'proven', 34, { parentIds: ['root-done'] }) },
    { node: makeChat('active-branch', 'Extract RetryPolicy clock', 'running', 3, { parentIds: ['root-done'] }) },
    { node: makeChat('sub-1', 'Audit exit codes', 'running', 2, { openedBy: 'active-branch' }) },
    { node: makeChat('sub-2', 'Confirm exit-3 breaking', 'needs_you', 1, { openedBy: 'sub-1' }) },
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

  assert.equal(layout.planets.length, 7);
  const byId = new Map(layout.planets.map((p) => [p.node.id, p]));
  assert.equal(byId.get('done-child')!.ring, 'moon', 'same-tier child orbits settled parent as moon');
  assert.equal(byId.get('active-branch')!.ring, 'active', 'active branch off settled parent promotes to ACTIVE arc');
  assert.equal(byId.get('sub-1')!.ring, 'moon', 'explicit openedBy sub-chat orbits parent as moon');
  assert.equal(byId.get('sub-2')!.ring, 'moon', 'grandchild sub-chat orbits sub-chat as sub-moon');
  assert.ok(layout.links.some((l) => l.kind === 'parent' && l.fromId === 'root-done' && l.toId === 'active-branch'));
  assert.ok(layout.links.some((l) => l.kind === 'parent' && l.fromId === 'sub-1' && l.toId === 'sub-2'));
  assert.ok(
    byId.get('cyc-a')!.ring !== 'moon' || byId.get('cyc-b')!.ring !== 'moon',
    'cycle in openedBy breaks cleanly so at least one node stays a root planet'
  );
});

test('computeChatOrbitLayout scales planet radii cleanly by actual chat artifact count', () => {
  const chats = [
    { node: makeChat('tiny', 'Quick ping', 'running', 2, { files: [] }) },
    {
      node: makeChat('rich', 'Refactor retry engine', 'running', 3, {
        files: [{ path: 'rat/retry.py' }, { path: 'rat/cli.py' }, { path: 'tests/test_retry.py' }],
        diff: 'diff --git a/rat/retry.py b/rat/retry.py\n+ok',
        rawLog: [
          { id: 'm1', role: 'assistant', content: 'Checked', checkPassed: true, diff: '+line' },
          { id: 'm2', role: 'assistant', content: 'Verified', checkPassed: true },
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
  assert.equal(tiny.artifactCount, 0);
  assert.ok(rich.artifactCount >= 5);
  assert.ok(rich.r > tiny.r + 6, `rich chat radius (${rich.r}) must visibly exceed tiny chat radius (${tiny.r})`);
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

test('chats of one kind spread over several rings where there is width, and the kind is named once', () => {
  assert.deepEqual(ringsPerKind([4], 900), [2]);
  assert.deepEqual(ringsPerKind([4], 150), [1]);
  assert.deepEqual(ringsPerKind([2, 6, 8], 300), [1, 1, 1]);
  assert.deepEqual(ringsPerKind([2, 6, 8], 560), [1, 1, 2]);

  const chats = Array.from({ length: 7 }, (_, i) => ({ node: makeChat(`p${i}`, `Chat ${i}`, 'done', 60 * i), pastKey: `k${i}` }));
  const layout = computeChatOrbitLayout('rat', chats, 1220, 900, { left: 16, top: 52, right: 16, bottom: 140 });
  assert.equal(layout.arcs.length, 3);
  assert.deepEqual(layout.arcs.map((a) => a.named), [true, false, false]);
  assert.equal(layout.planets.length, 7);
  const newest = layout.planets.find((p) => p.node.id === 'p0')!;
  const oldest = layout.planets.find((p) => p.node.id === 'p6')!;
  assert.ok(newest.x > oldest.x, 'the newest is on the ring nearest to the project');
});

test('names never run into each other or a neighbour: one without room is tucked away, those at work keep theirs', () => {
  const files = Array.from({ length: 12 }, (_, i) => ({ path: `f${i}.ts` }));
  const chats = Array.from({ length: 10 }, (_, i) => ({
    node: makeChat(`p${i}`, `A chat with a rather long name ${i}`, i < 2 ? 'running' : 'done', 60 * i, { files }),
    ...(i < 2 ? {} : { pastKey: `k${i}` }),
  }));
  for (const [w, h] of [[640, 700], [700, 900], [1220, 900], [1060, 640]]) {
    const room = { left: 16, top: 52, right: 16, bottom: 140 };
    const { planets } = computeChatOrbitLayout('rat', chats, w, h, room);
    const named = planets.filter((p) => !p.labelTucked);
    for (const p of named) {
      for (const q of planets) {
        if (p === q) continue;
        assert.equal(rectsOverlap(planetLabelRect(p), planetBodyRect(q), 0), false, `${w}: ${p.node.id} on ${q.node.id}`);
        if (!q.labelTucked) assert.equal(rectsOverlap(planetLabelRect(p), planetLabelRect(q), 0), false);
      }
    }
    if (w >= 700) assert.ok(named.some((p) => p.node.id === 'p0'));
    if (w > 1200) assert.equal(named.length, planets.length, 'with width there is room for every name');
  }
});

test('the count on the sun breaks where it would run over the edge', () => {
  assert.deepEqual(wrapStats(['29 chats', '2 running', '27 done'], 40), ['29 chats · 2 running · 27 done']);
  assert.deepEqual(wrapStats(['29 chats', '2 running', '27 done'], 21), ['29 chats · 2 running', '27 done']);
});

test('orbit totals distinguish queued and failed tasks from running chats and questions', () => {
  const statuses = ['queued', 'red', 'running', 'needs_you', 'proven'] as const;
  const chats = statuses.map((s) => ({ node: makeChat(s, s, s, 1) }));
  const { counts, core } = computeChatOrbitLayout('app', chats, 1280, 800, {
    left: 20, top: 64, right: 20, bottom: 160,
  });
  assert.deepEqual(counts, { total: 5, running: 1, queued: 1, failed: 1, needsYou: 1, done: 1 });
  for (const label of ['1 running', '1 queued', '1 failed', '1 needs you', '1 done']) {
    assert.ok(core.statsLines.join(' ').includes(label), label);
  }
});
