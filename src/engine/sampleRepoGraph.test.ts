import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHexTree, layLevel, ROOT, visibleLinksAtLevel } from './hexMap';
import { getSampleFileInsides, getSampleRepoGraph } from './sampleRepoGraph';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

test('getSampleRepoGraph returns rich parts, links, and drillable symbols for rat', () => {
  const graph = getSampleRepoGraph('rat');
  assert.ok(graph && graph.available);
  assert.ok((graph.parts?.length ?? 0) >= 4);
  assert.ok((graph.links?.length ?? 0) >= 8);

  const insides = getSampleFileInsides('rat', 'rat/cli.py');
  assert.ok(insides.length >= 3);

  const ratChats = SAMPLE_WORK_GRAPH_REPOS[0].nodes.map((node) => ({ node }));
  const tree = buildHexTree(graph, { 'rat/cli.py': insides }, ratChats, {}, Date.now() / 1000);
  const rootBoxes = layLevel(tree, ROOT);
  assert.ok(rootBoxes.length >= 4);
  const ratPartBoxes = layLevel(tree, 'part:rat');
  assert.ok(ratPartBoxes.some((b) => b.node.id === 'file:rat/cli.py'));

  // At ROOT, static links fold cleanly into cross-part dependencies (tests -> rat, bench -> rat)
  const rootLinks = visibleLinksAtLevel(tree, rootBoxes, graph.links ?? []);
  assert.ok(rootLinks.some((e) => e.fromId === 'part:tests' && e.toId === 'part:rat' && e.weight >= 3));
  assert.ok(rootLinks.some((e) => e.fromId === 'part:bench' && e.toId === 'part:rat' && e.weight >= 2));

  // Inside part:rat, static links resolve to direct file-to-file edges (cli.py -> retry.py, context.py -> slicer.py)
  const fileLinks = visibleLinksAtLevel(tree, ratPartBoxes, graph.links ?? []);
  assert.ok(fileLinks.some((e) => e.fromId === 'file:rat/cli.py' && e.toId === 'file:rat/retry.py'));
  assert.ok(fileLinks.some((e) => e.fromId === 'file:rat/context.py' && e.toId === 'file:rat/slicer.py'));
});

test('getSampleRepoGraph synthesizes a valid fallback graph from chat files for non-preset repos', () => {
  const agentP = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'agent-p')!;
  const graph = getSampleRepoGraph(
    'agent-p',
    agentP.nodes.map((node) => ({ node }))
  );
  assert.ok(graph && graph.available);
  assert.ok((graph.parts?.length ?? 0) >= 2);
  assert.equal(getSampleRepoGraph('_inbox'), null);
});
