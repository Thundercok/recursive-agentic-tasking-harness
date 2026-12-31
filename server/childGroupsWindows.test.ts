import test from 'node:test';
import assert from 'node:assert/strict';
import * as groups from './childGroups.ts';

// On Windows, Stop and timeouts called child.kill(), which ends only the Python process: the agent CLIs it started
// kept running (and spending). Now the tree is ended with `taskkill /PID <pid> /T /F`. There is no Windows here, so
// these tests act as win32 with a stand-in for execFile and check what would be run; real Windows is unverified.

const sleeper = () => groups.spawnGroup(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {});
const exited = (child: ReturnType<typeof sleeper>) =>
  new Promise<void>((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve() : child.once('exit', () => resolve())));

test('win32: a kill runs taskkill /PID <pid> /T /F, directly (no shell), not child.kill()', async (t) => {
  assert.equal(typeof groups.setTreeKillHostForTests, 'function', 'childGroups has no Windows tree kill');
  const calls: Array<{ file: string; args: string[]; opts: unknown }> = [];
  const restore = groups.setTreeKillHostForTests({
    platform: 'win32',
    execFile: (file, args, opts, cb) => {
      calls.push({ file, args, opts });
      cb(null);
      return undefined;
    },
  });
  t.after(restore);
  const child = sleeper();
  t.after(() => child.kill('SIGKILL'));
  groups.killGroup(child, 50);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(calls[0], { file: 'taskkill', args: ['/PID', String(child.pid), '/T', '/F'], opts: { windowsHide: true } });
  // The stand-in killed nothing, and child.kill() was not used instead: the child is still running.
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, null);
  assert.ok(calls.length >= 2, 'the follow-up after the grace period runs taskkill again');
});

test('win32: when taskkill cannot run, the child itself is still ended', async (t) => {
  const restore = groups.setTreeKillHostForTests({
    platform: 'win32',
    execFile: (_file, _args, _opts, cb) => {
      cb(Object.assign(new Error('spawn taskkill ENOENT'), { code: 'ENOENT' }));
      return undefined;
    },
  });
  t.after(restore);
  const child = sleeper();
  t.after(() => child.kill('SIGKILL'));
  groups.killGroup(child, 5000);
  await exited(child);
  assert.ok(child.signalCode !== null || child.exitCode !== null);
});

test('POSIX is unchanged: no taskkill, the process group is signalled', { skip: process.platform === 'win32' }, async (t) => {
  let execs = 0;
  const restore = groups.setTreeKillHostForTests({
    execFile: (_f, _a, _o, cb) => {
      execs += 1;
      cb(null);
      return undefined;
    },
  });
  t.after(restore);
  const child = sleeper();
  groups.killGroup(child, 2000);
  await exited(child);
  assert.equal(execs, 0);
  assert.equal(child.signalCode, 'SIGTERM');
});
