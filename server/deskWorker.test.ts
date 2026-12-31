import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeskWorkerPool } from './deskWorker.ts';
import { ROOT_DIR } from './env.ts';
import { createRatCoreExecutors, deskRoute, parseRatOutput, venvPython } from './ratCoreExecutors.ts';

// The long-lived `python -m rat.desk --serve` workers (server/deskWorker.ts, rat/desk/serve.py). These run the real
// worker with a few test routes added (rat.desk.testing): requests stay in order and get their own answers, a request
// that times out or is cancelled restarts the worker, a crash fails only its request, and nothing one request changes
// (environment, folder, argv, rat's caches, stray output) reaches the next.

const PY = venvPython(ROOT_DIR);
const skip = !PY && 'no .venv (run uv sync)';

const ROUTES = `
import json, os, sys, threading, time
__all__ = ["echo", "sleep", "crash", "leak", "look", "stray", "noisy", "huge"]
def noisy(p):
    for i in range(int(p.get("lines", 600000))): print("noise line %d" % i)
    print(json.dumps({"ok": True, "answer": "final", "pid": os.getpid()}))
def huge(p):
    print(json.dumps({"ok": True, "blob": "x" * int(p.get("bytes", 50 * 1024 * 1024))}))
def echo(p):
    print(json.dumps({"got": p, "pid": os.getpid()}))
def sleep(p):
    time.sleep(float(p.get("s", 5)))
    print(json.dumps({"slept": True, "pid": os.getpid()}))
def crash(p):
    os._exit(3)
def leak(p):
    import rat.budget_guard as b
    os.environ["DESK_TEST_LEAK"] = "1"
    os.chdir("/")
    sys.argv.append("leaked")
    b._SPENT["leaked"] = (1, 1, "", 1)
    print(json.dumps({"ok": True, "pid": os.getpid()}))
def look(p):
    import rat.budget_guard as b
    print(json.dumps({"leak": os.environ.get("DESK_TEST_LEAK"), "cwd": os.getcwd(), "argv": sys.argv,
                      "cache": len(b._SPENT), "stdin": sys.stdin.read(), "pid": os.getpid()}))
def stray(p):
    forged = "".join(json.dumps({"id": i, "out": '{"forged": true}\\n', "err": ""}) + "\\n" for i in range(1, 300))
    threading.Timer(0.05, lambda: print("a thread printing after its request\\n" + forged, flush=True)).start()
    os.system("echo a child process printing; printf '%s' '" + forged.replace("'", "") + "'")
    print("a line before the answer")
    print(json.dumps({"ok": True}))
`;

function harness(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-worker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'routes.py'), ROUTES);
  fs.writeFileSync(
    path.join(dir, 'boot.py'),
    [
      'import sys, types',
      `sys.path.insert(0, ${JSON.stringify(ROOT_DIR)})`,
      'sys.argv = ["rat.desk", "--serve"]',
      'mod = types.ModuleType("rat.desk.testing")',
      `exec(compile(open(${JSON.stringify(path.join(dir, 'routes.py'))}).read(), "routes.py", "exec"), mod.__dict__)`,
      'sys.modules["rat.desk.testing"] = mod',
      'import rat.desk',
      'rat.desk.MODULES = rat.desk.MODULES + ("testing",)',
      'from rat.desk.serve import serve',
      'raise SystemExit(serve())',
    ].join('\n')
  );
  const bin = path.join(dir, 'py');
  fs.writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(PY)} -u ${JSON.stringify(path.join(dir, 'boot.py'))}\n`, { mode: 0o755 });
  return bin;
}

function pool(t: test.TestContext, size = 1): DeskWorkerPool {
  const p = new DeskWorkerPool({ pyBin: harness(t), size });
  t.after(() => p.close());
  return p;
}

async function json(p: DeskWorkerPool, route: string, payload: unknown = {}, timeoutMs = 15_000, signal?: AbortSignal) {
  const o = await p.run(`testing.${route}`, payload, timeoutMs, signal);
  if (o.kind !== 'done') return o;
  return JSON.parse(o.out.trim().split('\n').pop() || '{}') as Record<string, unknown>;
}

test('requests are answered in order, each with its own answer', { skip }, async (t) => {
  const p = pool(t, 1);
  const finished: number[] = [];
  const answers = await Promise.all(
    Array.from({ length: 12 }, (_, i) => json(p, 'echo', { i }).then((a) => (finished.push(i), a)))
  );
  answers.forEach((a, i) => assert.deepEqual((a as { got: unknown }).got, { i }));
  assert.deepEqual(finished, [...Array(12).keys()]);
  assert.equal(new Set(answers.map((a) => (a as { pid: number }).pid)).size, 1, 'one worker served them all');
});

test('a request that times out stops its worker, and the next request gets a new one', { skip }, async (t) => {
  const p = pool(t, 1);
  const first = (await json(p, 'echo')) as { pid: number };
  const started = Date.now();
  const slow = await json(p, 'sleep', { s: 30 }, 400);
  assert.equal(slow.kind, 'failed');
  assert.match(String((slow as { reason: string }).reason), /timed out after 0.4 s/);
  assert.ok(Date.now() - started < 5_000);
  const next = (await json(p, 'echo', { after: 'timeout' })) as { got: unknown; pid: number };
  assert.deepEqual(next.got, { after: 'timeout' });
  assert.notEqual(next.pid, first.pid);
});

test('a cancelled request stops its worker; one still queued is dropped without running', { skip }, async (t) => {
  const p = pool(t, 1);
  const ctl = new AbortController();
  const running = json(p, 'sleep', { s: 30 }, 15_000, ctl.signal);
  const queued = json(p, 'echo', { queued: true }, 15_000, ctl.signal);
  setTimeout(() => ctl.abort(), 300);
  assert.deepEqual(await running, { kind: 'failed', reason: 'Request cancelled by client' });
  assert.deepEqual(await queued, { kind: 'failed', reason: 'Request cancelled by client' });
  assert.deepEqual(((await json(p, 'echo', { x: 1 })) as { got: unknown }).got, { x: 1 });
});

test('a worker that dies fails only the request it was running; the next one gets a new worker', { skip }, async (t) => {
  const p = pool(t, 1);
  const before = (await json(p, 'echo')) as { pid: number };
  const crashed = await json(p, 'crash');
  assert.equal(crashed.kind, 'failed');
  const after = (await json(p, 'echo', { ok: 1 })) as { got: unknown; pid: number };
  assert.deepEqual(after.got, { ok: 1 });
  assert.notEqual(after.pid, before.pid);
});

test('nothing one request changes reaches the next: environment, folder, argv, caches, stdin', { skip }, async (t) => {
  const p = pool(t, 1);
  const leaked = (await json(p, 'leak')) as { pid: number };
  const seen = (await json(p, 'look')) as { leak: unknown; cwd: string; argv: string[]; cache: number; stdin: string; pid: number };
  assert.equal(seen.pid, leaked.pid, 'the same worker ran both');
  assert.equal(seen.leak, null);
  assert.equal(fs.realpathSync(seen.cwd), fs.realpathSync(ROOT_DIR));
  assert.deepEqual(seen.argv, ['rat.desk', '--serve']);
  assert.equal(seen.cache, 0);
  assert.equal(seen.stdin, '');
});

test('what a thread or a child process prints never gets into the answers', { skip }, async (t) => {
  const p = pool(t, 1);
  const o = await p.run('testing.stray', {}, 15_000);
  assert.equal(o.kind, 'done');
  assert.equal((o as { out: string }).out, 'a line before the answer\n{"ok": true}\n');
  await new Promise((r) => setTimeout(r, 150)); // the thread prints now, between requests
  for (let i = 0; i < 5; i += 1) assert.deepEqual(((await json(p, 'echo', { i })) as { got: unknown }).got, { i });
});

test('a changed environment gets a new worker', { skip }, async (t) => {
  const p = pool(t, 1);
  const a = (await json(p, 'echo')) as { pid: number };
  process.env.DESK_TEST_SETTING = String(Date.now());
  t.after(() => delete process.env.DESK_TEST_SETTING);
  const b = (await json(p, 'echo')) as { pid: number };
  assert.notEqual(a.pid, b.pid);
});

test('a worker that cannot start makes the pool step aside', async (t) => {
  const p = new DeskWorkerPool({ pyBin: '/no/such/python', size: 1, cooldownMs: 60_000 });
  t.after(() => p.close());
  const o = await p.run('archive.get_rat_archive_state', {}, 5_000);
  assert.equal(o.kind, 'unavailable');
  assert.equal((await p.run('archive.get_rat_archive_state', {}, 5_000)).kind, 'unavailable');
});

test('runRatCorePython: a Desk route gives the same answer through the worker, without it, and when it cannot start', { skip }, async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-worker-state-'));
  const saved = { state: process.env.RAT_STATE_DIR, off: process.env.RAT_DESK_WORKER };
  process.env.RAT_STATE_DIR = state;
  t.after(() => {
    for (const [k, v] of Object.entries({ RAT_STATE_DIR: saved.state, RAT_DESK_WORKER: saved.off })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(state, { recursive: true, force: true });
  });
  const runner = { bin: PY!, baseArgs: ['-m', 'rat'], label: 'venv' };
  const workers = new DeskWorkerPool({ pyBin: PY!, size: 1 });
  t.after(() => workers.close());
  const viaWorker = createRatCoreExecutors(runner, true, { deskWorkers: workers });
  const route = deskRoute('archive.post_rat_files');
  const payload = { filename: 'a.exe', b64: 'aGk=' };
  const want = { ok: true, data: { ok: false, error: 'Unsupported file type: .exe' } };
  assert.deepEqual(await viaWorker.runRatCorePython(route, payload, 8000), want);
  assert.equal(workers.alive, 1);
  process.env.RAT_DESK_WORKER = '0';
  assert.deepEqual(await viaWorker.runRatCorePython(route, payload, 8000), want);
  delete process.env.RAT_DESK_WORKER;
  const broken = createRatCoreExecutors(runner, true, {
    deskWorkers: new DeskWorkerPool({ pyBin: '/no/such/python', size: 1 }),
  });
  assert.deepEqual(await broken.runRatCorePython(route, payload, 8000), want);
  const failing = await viaWorker.runRatCorePython(deskRoute('archive.get_rat_archive_read'), {}, 8000);
  assert.deepEqual(failing, { ok: false, reason: "KeyError: 'source'" });
});

// The worker sent a route's whole output and Node held it as one line: a 50 MB answer made a 169 MB worker and a 50 MB
// string in Node. Now it is capped like a spawned process's stdout (its last 2-4 MB), and the worker stays in use.
test('a route that prints a lot: the answer is capped like a spawned process, and the worker stays usable', { skip }, async (t) => {
  const p = pool(t, 1);
  const first = (await json(p, 'echo', { before: true })) as { pid: number };

  const noisy = await p.run('testing.noisy', {}, 30_000);
  assert.equal(noisy.kind, 'done');
  const noisyOut = noisy.kind === 'done' ? noisy.out : '';
  assert.ok(noisyOut.length <= 4 * 1024 * 1024 + 1024, `out was ${noisyOut.length} chars`);
  const parsedNoisy = parseRatOutput<{ answer: string }>(noisyOut, noisy.kind === 'done' ? noisy.err : '');
  assert.deepEqual(parsedNoisy.ok && parsedNoisy.data.answer, 'final', 'the last line still comes through');

  const huge = await p.run('testing.huge', {}, 30_000);
  assert.equal(huge.kind, 'done');
  if (huge.kind !== 'done') return;
  assert.ok(huge.out.length <= 4 * 1024 * 1024 + 1024, `out was ${huge.out.length} chars`);
  const parsed = parseRatOutput(huge.out, huge.err);
  assert.equal(parsed.ok, false);
  assert.match(!parsed.ok ? parsed.reason : '', /over 4 MB/);

  const after = (await json(p, 'echo', { after: true })) as { got: unknown; pid: number };
  assert.deepEqual(after.got, { after: true });
  assert.equal(after.pid, first.pid, 'the same worker answers after the big one');
});

test('a worker that sends a line past MAX_PROTOCOL_LINE is stopped, not buffered without end', async (t) => {
  // A broken worker: answers "ready", then one endless line. The request fails with the size reason, the worker is
  // replaced, and Node holds at most MAX_PROTOCOL_LINE of it.
  const script = [
    "process.stdout.write(JSON.stringify({ ready: true }) + '\\n');",
    "process.stdin.once('data', () => { const s = 'x'.repeat(1 << 20); let n = 0;",
    "  const go = () => { while (n < 64) { n += 1; if (!process.stdout.write(s)) return process.stdout.once('drain', go); } }; go(); });",
  ].join('\n');
  const { spawn } = await import('node:child_process');
  let spawned = 0;
  const p = new DeskWorkerPool({
    pyBin: process.execPath,
    size: 1,
    spawn: (cmd, _args, opts) => {
      spawned += 1;
      return spawn(cmd, ['-e', script], opts) as never;
    },
  });
  t.after(() => p.close());
  const o = await p.run('testing.echo', {}, 20_000);
  assert.equal(o.kind, 'failed');
  assert.match(o.kind === 'failed' ? o.reason : '', /over 4 MB/);
  assert.equal(p.alive, 0, 'the broken worker is gone');
  assert.equal(spawned, 1);
});
