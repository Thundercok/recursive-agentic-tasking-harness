import test from 'node:test';
import assert from 'node:assert/strict';
import { computeProjectsOrbitLayout, type ProjectOrbitInput } from './projectsOrbitLayout';
import type { WorkNode } from './workGraph';

function fakeNode(id: string, repoId: string, status: WorkNode['status'] = 'done'): WorkNode {
  return {
    id,
    repoId,
    title: `Task ${id}`,
    step: 'do',
    status,
    agent: 'rat',
    parentIds: [],
    updatedMinutesAgo: 5,
    createdOrder: 1,
    summary: `Summary for ${id}`,
    files: [{ path: 'src/index.ts', added: 10, removed: 2 }],
  };
}

test('computeProjectsOrbitLayout enforces zero planet overlaps across 1440x900 and 1280x800 and places drifting loose stars', () => {
  const repos: ProjectOrbitInput[] = [
    { repoId: 'rat', displayName: 'rat', nodes: [fakeNode('1', 'rat', 'needs_you'), fakeNode('2', 'rat', 'running'), fakeNode('3', 'rat', 'red'), fakeNode('4', 'rat', 'done')], activeCount: 4, waitingCount: 1, runningCount: 1, failedCount: 1, pinned: true },
    { repoId: 'beauty-ai-consultant', displayName: 'beauty-ai-consultant', nodes: [fakeNode('5', 'beauty-ai-consultant', 'needs_you'), fakeNode('6', 'beauty-ai-consultant', 'done')], activeCount: 2, waitingCount: 1, runningCount: 0, failedCount: 0, pinned: false },
    { repoId: 'discrete-messenger', displayName: 'discrete-messenger', nodes: [fakeNode('7', 'discrete-messenger', 'needs_you')], activeCount: 1, waitingCount: 1, runningCount: 0, failedCount: 0, pinned: false },
    { repoId: 'agent-p', displayName: 'agent-p', nodes: [fakeNode('8', 'agent-p', 'done')], activeCount: 1, waitingCount: 0, runningCount: 0, failedCount: 0, pinned: false },
    { repoId: 'tool-lm', displayName: 'tool-lm', nodes: [], activeCount: 0, waitingCount: 0, runningCount: 0, failedCount: 0, pinned: false },
    { repoId: 'tempotec', displayName: 'tempotec', nodes: [], activeCount: 0, waitingCount: 0, runningCount: 0, failedCount: 0, pinned: false },
  ];
  const loose: WorkNode[] = [
    fakeNode('loose-1', '_inbox', 'done'),
    fakeNode('loose-2', '_inbox', 'needs_you'),
  ];
  const meta: WorkNode[] = [fakeNode('meta-1', 'Github', 'done')];

  for (const [w, h] of [[1440, 900], [1280, 800]] as const) {
    const layout = computeProjectsOrbitLayout(repos, loose, meta, w, h, {
      left: 24,
      top: 52,
      right: 24,
      bottom: 132,
    });
    assert.equal(layout.planets.length, 6);
    assert.equal(layout.driftingStars.length, 2);
    assert.equal(layout.metaSatellites.length, 1);

    for (let i = 0; i < layout.planets.length; i++) {
      for (let j = i + 1; j < layout.planets.length; j++) {
        const a = layout.planets[i];
        const b = layout.planets[j];
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        assert.ok(dist >= a.r + b.r + 18, `Repos ${a.repoId} and ${b.repoId} overlapped at ${w}x${h}: dist=${dist.toFixed(1)}`);
      }
    }
  }
});
