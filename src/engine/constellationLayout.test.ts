import assert from 'node:assert/strict';
import test from 'node:test';
import { computeSkyLayout, extractChatArtifacts } from './constellationLayout';
import type { WorkNode } from './workGraph';

function makeNode(id: string, title: string, overrides: Partial<WorkNode> = {}): WorkNode {
  return {
    id,
    repoId: '_inbox',
    parentIds: [],
    title,
    summary: '',
    status: 'done',
    step: 'do',
    agent: 'test',
    files: [],
    updatedMinutesAgo: 10,
    createdOrder: 1,
    ...overrides,
  } as WorkNode;
}

test('extractChatArtifacts counts real files, diffs, checks, replies, and sub-chats', () => {
  const parent = makeNode('c1', 'Design architecture', {
    files: [{ path: 'docs/plan.md' }, { path: 'src/app.ts' }, { path: 'docs/plan.md' }],
    rawLog: [
      { id: 'u1', role: 'user', content: 'Plan it' },
      { id: 'a1', role: 'assistant', content: 'x'.repeat(120), diff: '+hello', checkPassed: null },
      { id: 'a2', role: 'assistant', content: 'Checked', checkPassed: true },
    ],
  });
  const child = makeNode('c2', 'Draft schema', { openedBy: 'c1' });
  const map = new Map<string, readonly WorkNode[]>([['c1', [child]]]);
  const res = extractChatArtifacts(parent, map);
  assert.equal(res.breakdown.files, 2); // deduplicated
  assert.equal(res.breakdown.diffs, 1);
  assert.equal(res.breakdown.outputs, 1);
  assert.equal(res.breakdown.checks, 1);
  assert.equal(res.breakdown.subchats, 1);
  assert.equal(res.artifacts.length, 6);
});

test('computeSkyLayout scales size and MST lines with real artifact count', () => {
  const big = makeNode('big', 'Major research chat', {
    status: 'running',
    files: [{ path: 'a.ts' }, { path: 'b.ts' }, { path: 'c.ts' }, { path: 'd.ts' }],
    diff: '+diff',
  });
  const pair = makeNode('pair', 'Medium note', {
    files: [{ path: 'b.ts' }, { path: 'e.ts' }],
  });
  const lone = makeNode('lone', 'Quick question', { status: 'needs_you' });
  const sky = computeSkyLayout([{ node: lone }, { node: pair }, { node: big }], 1280, 760, {
    left: 16,
    top: 52,
    right: 16,
    bottom: 96,
  });

  const cBig = sky.constellations.find((c) => c.node.id === 'big')!;
  const cPair = sky.constellations.find((c) => c.node.id === 'pair')!;
  const cLone = sky.constellations.find((c) => c.node.id === 'lone')!;

  assert.equal(cBig.tier, 3);
  assert.equal(cPair.tier, 2);
  assert.equal(cLone.tier, 1);
  assert.ok(cBig.spread > cPair.spread && cPair.spread > cLone.spread);
  assert.equal(cBig.lines.length, cBig.stars.length - 1, 'MST has N-1 edges');
  assert.equal(cLone.lines.length, 0);
  assert.equal(cBig.isConstellation, true);
  assert.equal(cLone.isConstellation, false);
  assert.equal(cLone.tone, 'attn');
  // Shared file `b.ts` links big <-> pair
  assert.ok(sky.bridges.some((b) => b.reason === 'file' && ((b.fromId === 'big' && b.toId === 'pair') || (b.fromId === 'pair' && b.toId === 'big'))));
  assert.equal(sky.summary.total, 3);
  assert.equal(sky.summary.constellations, 2);
  assert.equal(sky.summary.active, 2);
});

test('computeSkyLayout stays within viewport bounds for empty and crowded skies', () => {
  const empty = computeSkyLayout([], 1000, 680, { left: 16, top: 52, right: 16, bottom: 96 });
  assert.equal(empty.constellations.length, 0);
  assert.equal(empty.summary.total, 0);

  const many = Array.from({ length: 16 }, (_, i) => ({
    node: makeNode(`n${i}`, `Note ${i}`, {
      files: i % 3 === 0 ? [{ path: `f${i}a.md` }, { path: `f${i}b.md` }, { path: `f${i}c.md` }] : [],
    }),
  }));
  const sky = computeSkyLayout(many, 1280, 760, { left: 16, top: 52, right: 16, bottom: 96 });
  assert.equal(sky.constellations.length, 16);
  for (const c of sky.constellations) {
    assert.ok(Number.isFinite(c.cx) && Number.isFinite(c.cy));
    assert.ok(c.cx >= 0 && c.cx <= sky.width);
    assert.ok(c.cy >= 0 && c.cy <= sky.height);
  }
});
