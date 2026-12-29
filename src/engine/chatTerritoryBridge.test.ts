import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChatFileMoons,
  buildCornerMiniMapLayout,
  resolveChatTerritoryIds,
} from './chatTerritoryBridge';
import { getSampleRepoGraph } from './sampleRepoGraph';
import type { WorkNode } from './workGraph';

const makeChat = (files: Array<{ path: string; added?: number; removed?: number }>): WorkNode =>
  ({
    id: 'c1',
    repoId: 'rat',
    parentIds: [],
    title: 'Fix retry policy',
    summary: '',
    status: 'red',
    step: 'do',
    agent: 'claude',
    files,
    updatedMinutesAgo: 2,
    createdOrder: 1,
  }) as WorkNode;

test('resolveChatTerritoryIds maps touched files onto HexMap territory ids ordered by touch count', () => {
  const graph = getSampleRepoGraph('rat', [], 100_000);
  const chat = makeChat([
    { path: 'tests/test_retry.py' },
    { path: 'rat/cli.py' },
    { path: 'rat/retry.py' },
  ]);
  assert.deepEqual(resolveChatTerritoryIds(chat, graph), ['rat', 'tests']);
});

test('buildChatFileMoons creates deduplicated clickable file moons with HexMap warmth and part links', () => {
  const graph = getSampleRepoGraph('rat', [], 100_000);
  const chat = makeChat([
    { path: 'rat/cli.py', added: 12, removed: 4 },
    { path: 'rat/retry.py', added: 5 },
    { path: 'rat/cli.py' },
    { path: 'docs/queue.md' },
  ]);
  const moons = buildChatFileMoons(chat, graph, 6, 100_000);
  assert.equal(moons.length, 3);
  assert.equal(moons[0].label, 'cli.py');
  assert.equal(moons[0].partId, 'rat');
  assert.equal(moons[0].warmth, 1);
  assert.equal(moons[2].partId, 'docs');
});

test('buildCornerMiniMapLayout mirrors real HexMap root territories inside 180x84 bounds', () => {
  const graph = getSampleRepoGraph('rat', [], 100_000);
  const mini = buildCornerMiniMapLayout(graph, 180, 84, 100_000);
  assert.equal(mini.territories.length, 4);
  for (const t of mini.territories) {
    assert.ok(t.polygonPath.startsWith('M') && t.polygonPath.endsWith('Z'), `${t.partId} has valid closed polygon`);
    assert.ok(t.cx >= 0 && t.cx <= 180 && t.cy >= 0 && t.cy <= 84, `${t.partId} center stays inside mini-map`);
  }
  const rat = mini.territories.find((t) => t.partId === 'rat')!;
  const bench = mini.territories.find((t) => t.partId === 'bench')!;
  assert.ok(rat.dotR > bench.dotR, '7-file rat territory has larger mini-map weight than 1-file bench');
});
