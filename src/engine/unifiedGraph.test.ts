import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildFallbackCapabilityGraph } from './capabilityGraph';
import { assignWorkNodesToDomains, computeUnifiedGraphLayout } from './unifiedGraph';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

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

  it('produces zero-overlap domain regions and positioned work nodes in unified lens', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const cap = buildFallbackCapabilityGraph('rat', ratRepo.nodes);
    const unified = computeUnifiedGraphLayout({
      lens: 'unified',
      domains: cap.nodes,
      domainEdges: cap.edges,
      workNodes: ratRepo.nodes,
    });

    assert.equal(unified.regions.length, 9);
    assert.equal(unified.nodes.length, ratRepo.nodes.length);
    assert.ok(unified.domainEdges.length >= 16);
    assert.ok(unified.edges.some((e) => e.kind === 'shared_file' && e.label === 'cli.py'));
    assert.ok(unified.edges.some((e) => e.kind === 'flow'));

    // Strictly zero overlapping domain region bounding boxes
    for (let i = 0; i < unified.regions.length; i++) {
      for (let j = i + 1; j < unified.regions.length; j++) {
        const a = unified.regions[i];
        const b = unified.regions[j];
        const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
        assert.equal(
          overlapX && overlapY,
          false,
          `regions ${a.domain.id} and ${b.domain.id} must not overlap`
        );
      }
    }

    // Strictly zero overlapping work node cards
    for (let i = 0; i < unified.nodes.length; i++) {
      for (let j = i + 1; j < unified.nodes.length; j++) {
        const a = unified.nodes[i];
        const b = unified.nodes[j];
        const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
        assert.equal(
          overlapX && overlapY,
          false,
          `work nodes ${a.node.id} and ${b.node.id} must not overlap`
        );
      }
    }

    // Expanded regions fully enclose their member work nodes
    for (const r of unified.regions) {
      if (!r.isExpanded) continue;
      for (const nid of r.workNodeIds) {
        const wn = unified.nodes.find((p) => p.node.id === nid)!;
        assert.ok(wn.x >= r.x && wn.x + wn.width <= r.x + r.width);
        assert.ok(wn.y >= r.y && wn.y + wn.height <= r.y + r.height);
      }
    }
  });

  it('collapses work cards into compact architectural tiles in architecture lens while preserving live counts', () => {
    const ratRepo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const cap = buildFallbackCapabilityGraph('rat', ratRepo.nodes);
    const arch = computeUnifiedGraphLayout({
      lens: 'architecture',
      domains: cap.nodes,
      domainEdges: cap.edges,
      workNodes: ratRepo.nodes,
    });

    assert.equal(arch.regions.length, 9);
    assert.equal(arch.nodes.length, 0);
    assert.equal(arch.edges.length, 0);
    assert.ok(arch.regions.every((r) => !r.isExpanded));
    assert.ok(arch.regionById.ui.workNodeIds.length >= 2);
    assert.equal(arch.regionById.safety.needsYouCount, 1);
    assert.equal(arch.regionById.vitals.workNodeIds.length, 0);
  });
});
