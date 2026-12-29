import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildFallbackCapabilityGraph } from './capabilityGraph';
import type { CapabilityNode } from './capabilityGraph';
import {
  assignWorkNodesToDomains,
  buildSharedFileArc,
  computeUnifiedGraphLayout,
  layoutStepsInBox,
  QUIET_AREA_H,
  type UnifiedGraphLayout,
} from './unifiedGraph';
import type { WorkNode } from './workGraph';
import { computeCanvasGroupFrames } from './workGraphGroups';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

function assertNothingOverlaps(layout: UnifiedGraphLayout): void {
  for (const list of [layout.regions, layout.nodes] as const) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        assert.equal(overlaps(list[i], list[j]), false, `items ${i} and ${j} overlap`);
      }
    }
  }
}

const rat = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
const ratGraph = buildFallbackCapabilityGraph('rat', rat.nodes);

const area = (id: string): CapabilityNode => ({
  id,
  label: id,
  files: [`${id}/a.py`],
  fileCount: 1,
  commits: [],
  chats: [],
});
const step = (id: string, over: Partial<WorkNode> = {}): WorkNode => ({
  ...rat.nodes[0],
  id,
  title: id,
  parentIds: [],
  files: [],
  sharedFile: undefined,
  waitsFor: undefined,
  createdOrder: 0,
  ...over,
});

describe('unifiedGraph engine (Architecture + Work Graph as ONE canvas)', () => {
  it('assigns every RAT sample work node to its authentic capability domain with parent inheritance', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const cap = buildFallbackCapabilityGraph('rat', ratRepo.nodes);
    const map = assignWorkNodesToDomains(ratRepo.nodes, cap.nodes);

    assert.equal(map['rat-token-diet'], 'diet');
    assert.equal(map['rat-exit-policy'], 'flow');
    assert.equal(map['rat-extract-clock'], 'flow');
    assert.equal(map['rat-audit-cli'], 'ui');
    assert.equal(map['rat-fix-retry'], 'ui');
    assert.equal(map['rat-exit-confirm'], 'safety');
    // docs/queue.md inherits its parent's domain (rat-fix-retry -> ui) so branch edges stay clean
    assert.equal(map['rat-queue-docs'], 'ui');
  });

  it('boxes the areas with work, shrinks the rest to one line, and overlaps nothing', () => {
    const layout = computeUnifiedGraphLayout({
      domains: ratGraph.nodes,
      domainEdges: ratGraph.edges,
      workNodes: rat.nodes,
    });
    assert.equal(layout.regions.length, 9);
    assert.equal(layout.nodes.length, rat.nodes.length);
    assertNothingOverlaps(layout);
    for (const r of layout.regions) {
      assert.equal(r.isExpanded, r.workNodeIds.length > 0);
      if (!r.isExpanded) {
        assert.equal(r.height, QUIET_AREA_H);
        continue;
      }
      for (const id of r.workNodeIds) {
        const n = layout.nodes.find((p) => p.node.id === id)!;
        assert.ok(n.x >= r.x && n.x + n.width <= r.x + r.width);
        assert.ok(n.y >= r.y && n.y + n.height <= r.y + r.height);
      }
    }
    assert.equal(layout.regionById.safety.needsYouCount, 1);
    assert.ok(layout.edges.some((e) => e.kind === 'shared_file' && e.label === 'cli.py'));
    assert.ok(layout.edges.some((e) => e.kind === 'flow'));
  });

  it('keeps the calm view to a few import lines but knows all of them', () => {
    const layout = computeUnifiedGraphLayout({
      domains: ratGraph.nodes,
      domainEdges: ratGraph.edges,
      workNodes: rat.nodes,
    });
    assert.ok(layout.domainEdges.length >= 16);
    const shown = layout.domainEdges.filter((e) => e.isPrimary).length;
    assert.ok(shown > 0 && shown <= 9, `${shown} lines shown`);
  });

  it('puts areas that nothing imports in a row under the work', () => {
    const domains = ['data', 'docs', 'public', 'scripts', 'src'].map(area);
    const layout = computeUnifiedGraphLayout({
      domains,
      domainEdges: [],
      workNodes: [step('a', { files: [{ path: 'src/a.py', added: 1, removed: 0 }] })],
    });
    assertNothingOverlaps(layout);
    const src = layout.regionById.src;
    assert.equal(src.isExpanded, true);
    for (const id of ['data', 'docs', 'public', 'scripts']) {
      assert.ok(layout.regionById[id].y > src.y + src.height);
    }
  });

  it('runs linked steps left to right, including a fork and a merge', () => {
    const inner = layoutStepsInBox([
      step('root'),
      step('left', { parentIds: ['root'], createdOrder: 1 }),
      step('right', { parentIds: ['root'], createdOrder: 2 }),
      step('merge', { parentIds: ['left', 'right'], createdOrder: 3 }),
      step('alone', { createdOrder: 4 }),
    ]);
    const x = (id: string) => inner.offsets.get(id)!.x;
    const y = (id: string) => inner.offsets.get(id)!.y;
    assert.ok(x('root') < x('left') && x('left') === x('right') && x('right') < x('merge'));
    assert.ok(y('left') < y('right'));
    assert.ok(y('alone') > y('right'), 'a step without links goes under the linked ones');
  });

  it('labels a file once, however many steps edit it', () => {
    const files = [{ path: 'src/a.py', added: 1, removed: 0 }];
    const workNodes = ['a', 'b', 'c', 'd'].map((id, i) =>
      step(id, { status: 'running', files, createdOrder: i })
    );
    const pair = (fromId: string, toId: string) => ({ fromId, toId, kind: 'file', sharedFiles: ['src/a.py'] });
    const layout = computeUnifiedGraphLayout({
      domains: [area('src')],
      domainEdges: [],
      workNodes,
      explicitCouplings: [pair('a', 'b'), pair('a', 'c'), pair('b', 'c')],
    });
    const shared = layout.edges.filter((e) => e.kind === 'shared_file');
    assert.equal(shared.length, 3, 'four steps need three links');
    assert.equal(shared.filter((e) => !e.labelHidden).length, 1);
  });

  it('runs shared-file lines through the gaps, never across a card', () => {
    const steps = Array.from({ length: 9 }, (_, i) => step(`s${i}`, { createdOrder: i }));
    const { offsets } = layoutStepsInBox(steps);
    const cards = steps.map((node) => ({
      node,
      depth: 0,
      ...offsets.get(node.id)!,
      width: 248,
      height: 92,
      hasIncoming: false,
      hasOutgoing: false,
    }));
    for (const a of cards) {
      for (const b of cards) {
        if (a === b) continue;
        const arc = buildSharedFileArc(a, b);
        const points = [...arc.path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
        for (let i = 1; i < points.length; i++) {
          for (let t = 0; t <= 1; t += 0.05) {
            const x = points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t;
            const y = points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t;
            const hit = cards.find(
              (c) => x > c.x + 1 && x < c.x + c.width - 1 && y > c.y + 1 && y < c.y + c.height - 1
            );
            assert.equal(hit, undefined, `${a.node.id}->${b.node.id} crosses ${hit?.node.id}`);
          }
        }
      }
    }
  });

  it('survives a cycle in saved data', () => {
    const inner = layoutStepsInBox([
      step('a', { parentIds: ['b'] }),
      step('b', { parentIds: ['a'], createdOrder: 1 }),
    ]);
    assert.equal(inner.offsets.size, 2);
  });

  it('gives an expanded manual group its own box and leaves a collapsed one alone', () => {
    const ids = [rat.nodes[0].id, rat.nodes[2].id];
    const base = { domains: ratGraph.nodes, domainEdges: ratGraph.edges, workNodes: rat.nodes };
    const layout = computeUnifiedGraphLayout({ ...base, groups: [{ id: 'g', nodeIds: ids }] });
    assertNothingOverlaps(layout);
    assert.equal(layout.nodes.length, rat.nodes.length);
    const [frame] = computeCanvasGroupFrames(
      [{ id: 'g', repoId: 'rat', title: 'G', nodeIds: ids, collapsed: false, createdAt: '' } as never],
      layout.nodes
    );
    for (const r of layout.regions) assert.equal(overlaps(frame, r), false, r.domain.id);
    for (const n of layout.nodes) {
      if (!ids.includes(n.node.id)) assert.equal(overlaps(frame, n), false, n.node.id);
    }
    const collapsed = computeUnifiedGraphLayout({
      ...base,
      groups: [{ id: 'g', nodeIds: ids, collapsed: true }],
    });
    assert.deepEqual(collapsed.nodes, computeUnifiedGraphLayout(base).nodes);
  });

  it('lays out 200 steps in a quarter of a second at most', () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      step(`n${i}`, {
        createdOrder: i,
        parentIds: i > 0 && i % 3 ? [`n${i - 1}`] : [],
        files: [{ path: ratGraph.nodes[i % 9].files[0], added: 1, removed: 0 }],
      })
    );
    const t = performance.now();
    const layout = computeUnifiedGraphLayout({
      domains: ratGraph.nodes,
      domainEdges: ratGraph.edges,
      workNodes: many,
    });
    const ms = performance.now() - t;
    assert.equal(layout.nodes.length, 200);
    assertNothingOverlaps(layout);
    assert.ok(ms < 250, `${ms.toFixed(1)} ms`);
  });

  it('puts a few areas two in a row, so that they can be read without zooming', () => {
    const domains = ['a', 'b', 'c'].map(area);
    const layout = computeUnifiedGraphLayout({
      domains,
      domainEdges: [],
      workNodes: domains.map((d) => step(`s-${d.id}`, { files: [{ path: `${d.id}/a.py` }] })),
    });
    assertNothingOverlaps(layout);
    assert.equal(new Set(layout.regions.map((r) => r.x)).size, 2);
    assert.ok(layout.bounds.width < 850, `${layout.bounds.width} wide`);
  });
});
