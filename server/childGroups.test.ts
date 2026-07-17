import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRatCoreExecutors } from './ratCoreExecutors.ts';

// A rat script that ignores SIGTERM and has a child of its own, like an agent CLI.
function script(pidFile: string): string {
  return [
    'import json, os, signal, subprocess, sys, time',
    'signal.signal(signal.SIGTERM, signal.SIG_IGN)',
    "kid = subprocess.Popen(['sleep', '60'])",
    `open(${JSON.stringify(pidFile)}, 'w').write(f"{os.getpid()} {kid.pid}")`,
    'time.sleep(60)',
  ].join('\n');
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return fn();
}

function pidsFrom(pidFile: string): number[] {
  return fs.readFileSync(pidFile, 'utf8').trim().split(' ').map(Number);
}

test('timeout ends the rat process and its children', { skip: process.platform === 'win32' }, async () => {
  const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ratgrp-')), 'pids');
  const { runRatCorePython } = createRatCoreExecutors(null, true);
  const res = await runRatCorePython(script(pidFile), {}, 1500);
  // "rat timed out" alone gave no clue how long it had been given.
  assert.deepEqual(res, { ok: false, reason: 'rat timed out after 1.5 s and was stopped.' });
  const pids = pidsFrom(pidFile);
  assert.ok(await waitFor(() => pids.every((p) => !alive(p)), 5000), `still alive: ${pids.filter(alive)}`);
});

test('an aborted request ends the rat process and its children', { skip: process.platform === 'win32' }, async () => {
  const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ratgrp-')), 'pids');
  const { runRatCorePython } = createRatCoreExecutors(null, true);
  const ac = new AbortController();
  const run = runRatCorePython(script(pidFile), {}, 60000, ac.signal);
  assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').includes(' '), 5000));
  ac.abort();
  assert.deepEqual(await run, { ok: false, reason: 'Request cancelled by client' });
  const pids = pidsFrom(pidFile);
  assert.ok(await waitFor(() => pids.every((p) => !alive(p)), 5000), `still alive: ${pids.filter(alive)}`);
});
