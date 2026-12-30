import assert from 'node:assert/strict';
import test from 'node:test';
import { isCriticalMemoryHealth, isLowMemoryHealth, resolveChatHealth } from './chatHealth';
import type { WorkNode } from './workGraph';

function makeNode(overrides: Partial<WorkNode>): WorkNode {
  return {
    id: 'n1',
    repoId: 'rat',
    title: 'Sample chat',
    parentIds: [],
    status: 'done',
    step: 'check',
    loopPath: ['do', 'check'],
    agent: 'claude',
    updatedMinutesAgo: 10,
    createdOrder: 1,
    summary: 'Summary',
    files: [{ path: 'rat/cli.py', added: 10, removed: 2 }],
    rawLog: [{ id: 'm1', role: 'user', content: 'Fix it', tokens: 8000 }],
    ...overrides,
  };
}

test('resolveChatHealth prefers live backend health verbatim when present', () => {
  const live = { level: 'rot' as const, verdict: 'Live verdict', memoryPct: 12, onTrackPct: 38 };
  const resolved = resolveChatHealth(makeNode({}), live);
  assert.deepEqual(resolved, live);
  assert.equal(isLowMemoryHealth(resolved), true);
  assert.equal(isCriticalMemoryHealth(resolved), true);
});

test('resolveChatHealth keeps short healthy chats green and flags heavy multi-round failed chats', () => {
  const healthy = resolveChatHealth(makeNode({ status: 'done', loopPath: ['do', 'check'] }));
  assert.equal(healthy.level, 'ok');
  assert.ok((healthy.memoryPct ?? 0) > 65);
  assert.equal(isLowMemoryHealth(healthy), false);

  const heavy = resolveChatHealth(
    makeNode({
      status: 'red',
      loopPath: ['do', 'check', 'fix', 'check', 'fix'],
      rawLog: [
        { id: '1', role: 'assistant', content: 'try 1', tokens: 42000, checkPassed: false },
        { id: '2', role: 'assistant', content: 'try 2', tokens: 48000, checkPassed: false },
      ],
    })
  );
  assert.equal(heavy.level, 'rot');
  assert.ok((heavy.memoryPct ?? 100) <= 30);
  assert.equal(isLowMemoryHealth(heavy), true);
});
