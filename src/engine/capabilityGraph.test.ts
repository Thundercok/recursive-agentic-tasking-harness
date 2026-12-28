import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildFallbackCapabilityGraph,
  computeCapabilityLayout,
  normalizeCapabilityGraphPayload,
} from './capabilityGraph';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

describe('capabilityGraph engine (0-token)', () => {
  it('normalizes live /api/rat/capability-graph JSON and strips dangling edges', () => {
    const payload = normalizeCapabilityGraphPayload({
      available: true,
      project: 'rat',
      head: '07df736',
      nodes: [
        {
          id: 'flow',
          label: 'Turn Flow & Order',
          files: ['rat/flow.py', 'rat/order.py'],
          fileCount: 2,
          commits: [{ hash: '07df736', when: '1h ago', subject: 'Wire capability graph' }],
          chats: [{ id: 'c1', title: 'Fix flow', archived: false, status: 'needs_you' }],
        },
        {
          id: 'store',
          label: 'Store, Engine & CLI',
          files: ['rat/store.py'],
          fileCount: 1,
          commits: [],
          chats: [],
        },
      ],
      edges: [
        { from: 'flow', to: 'store', weight: 12 },
        { from: 'flow', to: 'nonexistent', weight: 4 },
        { from: 'flow', to: 'flow', weight: 2 },
      ],
    });

    assert.ok(payload);
    assert.equal(payload.source, 'live');
    assert.equal(payload.nodes.length, 2);
    assert.equal(payload.edges.length, 1);
    assert.equal(payload.edges[0].weight, 12);
    assert.equal(payload.nodes[1].chats.length, 0);
    assert.equal(normalizeCapabilityGraphPayload({ available: false }), null);
  });

  it('builds realistic rat and ecp sample fallbacks without inventing fake chats', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const ratGraph = buildFallbackCapabilityGraph('rat', ratRepo.nodes);
    assert.equal(ratGraph.nodes.length, 9);
    assert.ok(ratGraph.edges.length >= 16);

    // Domains with no matching sample files MUST stay at 0 chats (never invented)
    const vitals = ratGraph.nodes.find((n) => n.id === 'vitals')!;
    assert.equal(vitals.chats.length, 0);
    const adapters = ratGraph.nodes.find((n) => n.id === 'adapters')!;
    assert.equal(adapters.chats.length, 0);
    const ui = ratGraph.nodes.find((n) => n.id === 'ui')!;
    assert.ok(ui.chats.length >= 2, 'ui should tie real sample nodes touching rat/cli.py');

    const ecpGraph = buildFallbackCapabilityGraph('embodied-crossmodal-perception', []);
    assert.ok(ecpGraph.nodes.some((n) => n.id === 'ecp/vision'));
    assert.ok(ecpGraph.edges.length >= 6);
    assert.ok(ecpGraph.nodes.every((n) => n.chats.length === 0));
  });

  it('computes a compact zero-overlap layout with O(1) hover adjacency sets', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const graph = buildFallbackCapabilityGraph('rat', ratRepo.nodes);
    const layout = computeCapabilityLayout(graph.nodes, graph.edges);

    assert.equal(layout.nodes.length, graph.nodes.length);
    assert.equal(layout.edges.length, graph.edges.length);

    // Tight bounded canvas (fits cleanly without horizontal scroll, nowhere near 4000x3000!)
    assert.ok(layout.width <= 680, `expected compact width <= 680, got ${layout.width}`);
    assert.ok(layout.height <= 760, `expected compact height <= 760, got ${layout.height}`);

    // Strictly zero overlapping bounding boxes
    for (let i = 0; i < layout.nodes.length; i++) {
      for (let j = i + 1; j < layout.nodes.length; j++) {
        const a = layout.nodes[i];
        const b = layout.nodes[j];
        const overlapsX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapsY = a.y < b.y + b.height && a.y + a.height > b.y;
        assert.equal(
          overlapsX && overlapsY,
          false,
          `nodes ${a.node.id} and ${b.node.id} must not overlap`
        );
      }
    }

    // Adjacency set includes connected dependencies
    assert.ok(layout.connectedByNodeId.flow.has('store'));
    assert.ok(layout.edgeIdsByNodeId.flow.has('cap-edge:flow->store'));
  });
});
