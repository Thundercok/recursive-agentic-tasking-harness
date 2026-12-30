import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChatFileMoons,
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
