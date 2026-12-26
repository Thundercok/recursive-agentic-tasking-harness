import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import express from 'express';
import { createTreeRunnerManager } from './treeRunnerManager.ts';
import { registerRatCoreTreeRoutes } from './ratCoreTreeRoutes.ts';
import type { createRatCoreExecutors } from './ratCoreExecutors.ts';

function createFakeChild() {
  const ee = new EventEmitter() as unknown as ChildProcessWithoutNullStreams & {
    written: string;
    killedByTest: boolean;
  };
  ee.written = '';
  ee.killedByTest = false;
  (ee as unknown as Record<string, unknown>).stdin = {
    write: (s: string) => {
      ee.written += s;
    },
    end: () => {},
  };
  (ee as unknown as Record<string, unknown>).stdout = { resume: () => {} };
  (ee as unknown as Record<string, unknown>).stderr = { resume: () => {} };
  return ee;
}

async function withServer(
  runRatCorePython: ReturnType<typeof createRatCoreExecutors>['runRatCorePython'],
  fn: (baseUrl: string, deps: { spawned: ReturnType<typeof createFakeChild>[] }) => Promise<void>
) {
  const app = express();
  app.use(express.json());
  const spawned: ReturnType<typeof createFakeChild>[] = [];
  const manager = createTreeRunnerManager({
    spawn: () => {
      const child = createFakeChild();
      spawned.push(child);
      return child;
    },
    kill: (child) => {
      (child as unknown as { killedByTest: boolean }).killedByTest = true;
      child.emit('exit', 0, 'SIGTERM');
    },
  });
  const fakeExecutors = {
    runRatCorePython,
    runRatCorePythonStream: async () => ({ ok: false as const, reason: 'unused' }),
  };
  registerRatCoreTreeRoutes(app, { bin: 'python3', baseArgs: ['-m', 'rat'], label: 'test' }, fakeExecutors, manager);

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`, { spawned });
  } finally {
    manager.cancelAll();
    server.close();
  }
}

test('POST /resume validates tree id and builder, enforces 409 lock, and POST /cancel unlocks', async () => {
  await withServer(
    async (_script, payload) => ({
      ok: true,
      data: { ok: true, tree: { id: (payload as { id: string }).id, status: 'running' }, events: [] } as never,
    }),
    async (baseUrl, { spawned }) => {
      // Invalid id
      const badId = await fetch(`${baseUrl}/api/rat-core/trees/BAD!/resume`, { method: 'POST' });
      assert.equal(badId.status, 400);

      // Unknown builder
      const badBuilder = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ builder: 'evil-shell' }),
      });
      assert.equal(badBuilder.status, 400);

      // Valid resume starts runner
      const okRes = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ builder: 'claude' }),
      });
      assert.equal(okRes.status, 202);
      const okJson = (await okRes.json()) as { ok: boolean; webManagedRunning: boolean };
      assert.equal(okJson.ok, true);
      assert.equal(okJson.webManagedRunning, true);
      assert.equal(spawned.length, 1);

      // Second concurrent resume returns 409 Conflict
      const conflictRes = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(conflictRes.status, 409);

      // PATCH while running returns 409 Conflict
      const patchConflict = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/nodes/n1`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retry: true }),
      });
      assert.equal(patchConflict.status, 409);

      // Cancel kills runner and unlocks
      const cancelRes = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(cancelRes.status, 200);
      const cancelJson = (await cancelRes.json()) as { stoppedProcess: boolean; webManagedRunning: boolean };
      assert.equal(cancelJson.stoppedProcess, true);
      assert.equal(cancelJson.webManagedRunning, false);
      assert.equal(spawned[0].killedByTest, true);
    }
  );
});

test('POST /decide validates decision/kind/secrets and supports approve + decline', async () => {
  const seenPayloads: unknown[] = [];
  await withServer(
    async (_script, payload) => {
      seenPayloads.push(payload);
      return {
        ok: true,
        data: { ok: true, tree: { id: 'abcd1234', status: 'running' }, events: [] } as never,
      };
    },
    async (baseUrl, { spawned }) => {
      const badDecision = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'maybe' }),
      });
      assert.equal(badDecision.status, 400);

      // Secret refusal on note
      const secretNote = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision: 'approve',
          note: 'Use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234567890',
        }),
      });
      assert.equal(secretNote.status, 400);

      // Approve budget gate and resume
      const approve = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', kind: 'budget', nodeId: 'n2', resume: true }),
      });
      assert.equal(approve.status, 200);
      const approveJson = (await approve.json()) as { ok: boolean; resumed: boolean };
      assert.equal(approveJson.ok, true);
      assert.equal(approveJson.resumed, true);
      assert.equal(spawned.length, 1);

      // Decline pauses and kills running process
      const decline = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'decline', nodeId: 'n2' }),
      });
      assert.equal(decline.status, 200);
      assert.equal(spawned[0].killedByTest, true);
      assert.equal(seenPayloads.length, 2);
    }
  );
});

test('PATCH /nodes/:nodeId validates inputs and updates lane/retry/skip', async () => {
  const seenPatches: unknown[] = [];
  await withServer(
    async (_script, payload) => {
      seenPatches.push(payload);
      return {
        ok: true,
        data: { ok: true, tree: { id: 'abcd1234', status: 'paused' }, events: [] } as never,
      };
    },
    async (baseUrl, { spawned }) => {
      // Invalid node id
      const badNode = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/nodes/bad$node`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retry: true }),
      });
      assert.equal(badNode.status, 400);

      // Unknown lane
      const badLane = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/nodes/n1`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lane: 'nonexistent-lane' }),
      });
      assert.equal(badLane.status, 400);

      // Valid retry with lane + resume
      const okPatch = await fetch(`${baseUrl}/api/rat-core/trees/abcd1234/nodes/n1`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lane: 'ollama', retry: true, resume: true }),
      });
      assert.equal(okPatch.status, 200);
      const okJson = (await okPatch.json()) as { ok: boolean; resumed: boolean };
      assert.equal(okJson.ok, true);
      assert.equal(okJson.resumed, true);
      assert.equal(spawned.length, 1);
      assert.equal(seenPatches.length, 1);
    }
  );
});
