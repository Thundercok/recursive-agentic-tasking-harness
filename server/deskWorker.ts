import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { killGroup, spawnGroup } from './childGroups.ts';
import { ROOT_DIR } from './env.ts';

/** Why an answer past the 2-4 MB cap cannot be read: same words as rat/desk/serve.py's OVERSIZE. */
export const OVERSIZE_ANSWER = "rat's answer was over 4 MB and was cut, so it cannot be read.";

/**
 * Long-lived `python -m rat.desk --serve` processes for the Web Desk's short routes (rat/desk/serve.py). A spawn per
 * request paid Python's start and rat's imports every time (rat.engine ~210 ms, rat.line ~110 ms, rat.store ~80 ms).
 *
 * One request at a time per worker, in order; a small pool (RAT_DESK_WORKERS, default 2) so one slow read does not
 * hold the others. A request that times out or is cancelled kills its worker (as a spawned process was killed) and
 * the next request starts a new one; a worker that dies mid-request fails that request only. A worker that cannot
 * start (or answer "ready") makes the pool step aside for a while and the caller spawns per request, as before.
 * A worker is replaced when the server's environment has changed since it started, so it never runs with old settings.
 */

export type DeskWorkerOutcome =
  | { kind: 'done'; out: string; err: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'unavailable'; reason: string };

export interface DeskWorkerPoolOptions {
  pyBin: string;
  size?: number;
  startTimeoutMs?: number;
  /** A worker is replaced after this many requests, so a slow leak cannot grow without end. */
  maxRequests?: number;
  /** How long the pool steps aside after a worker could not start. */
  cooldownMs?: number;
  spawn?: (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams;
  kill?: (child: ChildProcessWithoutNullStreams) => void;
  timedOutReason?: (timeoutMs: number) => string;
}

interface Job {
  id: number;
  route: string;
  payload: unknown;
  timeoutMs: number;
  resolve: (o: DeskWorkerOutcome) => void;
  timer?: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
}

function envKey(env: NodeJS.ProcessEnv): string {
  return JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * The longest protocol line held. The worker caps a route's output at 4 MB (rat/desk/serve.py), which JSON escaping
 * can grow at most 6 times; a longer line means a broken worker, which is stopped rather than buffered without end.
 */
export const MAX_PROTOCOL_LINE = 32 * 1024 * 1024;

function lastLine(text: string): string {
  return text.trim().split(/\r?\n/).pop() || '';
}

class DeskWorker {
  private readonly pool: DeskWorkerPool;
  readonly child: ChildProcessWithoutNullStreams;
  readonly envKey: string;
  ready = false;
  dead = false;
  served = 0;
  job: Job | null = null;
  private parts: string[] = [];
  private partsLen = 0;
  private discarding = false;
  private stderrTail = '';
  private readyWaiters: Array<(ok: boolean, why: string) => void> = [];

  constructor(pool: DeskWorkerPool, child: ChildProcessWithoutNullStreams, key: string, startTimeoutMs: number) {
    this.pool = pool;
    this.child = child;
    this.envKey = key;
    child.unref(); // an idle worker must not keep the server (or a test) alive; a pending request's timer does
    for (const s of [child.stdin, child.stdout, child.stderr] as unknown as Array<{ unref?: () => void }>) s?.unref?.();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onData(chunk));
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-8192);
    });
    child.on('error', (err) => this.onExit(`Desk worker could not run: ${err.message}`));
    child.on('exit', (code, sig) => this.onExit(lastLine(this.stderrTail) || `Desk worker exited (${sig ?? code}).`));
    const t = setTimeout(() => {
      if (!this.ready) {
        this.pool.kill(this);
        this.settleReady(false, `Desk worker did not start within ${startTimeoutMs} ms.`);
      }
    }, startTimeoutMs);
    t.unref();
  }

  whenReady(): Promise<{ ok: boolean; why: string }> {
    if (this.ready) return Promise.resolve({ ok: true, why: '' });
    if (this.dead) return Promise.resolve({ ok: false, why: 'Desk worker is gone.' });
    return new Promise((resolve) => this.readyWaiters.push((ok, why) => resolve({ ok, why })));
  }

  private settleReady(ok: boolean, why: string): void {
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const w of waiters) w(ok, why);
  }

  send(job: Job): void {
    this.job = job;
    this.served += 1;
    this.child.stdin.write(`${JSON.stringify({ id: job.id, route: job.route, payload: job.payload ?? {} })}\n`);
  }

  // Only the new chunk is searched for a line end, and a partial line is kept as parts: joining and searching the
  // whole buffer on every chunk made a 50 MB line take 11 s and ~900 MB in Node.
  private onData(chunk: string): void {
    if (this.discarding) return;
    let start = 0;
    let nl = chunk.indexOf('\n');
    while (nl >= 0) {
      const piece = chunk.slice(start, nl);
      const line = this.parts.length ? this.parts.join('') + piece : piece;
      this.parts = [];
      this.partsLen = 0;
      this.onLine(line);
      start = nl + 1;
      nl = chunk.indexOf('\n', start);
    }
    if (start < chunk.length) {
      this.parts.push(chunk.slice(start));
      this.partsLen += chunk.length - start;
      if (this.partsLen > MAX_PROTOCOL_LINE) this.onOversize();
    }
  }

  private onOversize(): void {
    this.discarding = true;
    this.parts = [];
    this.partsLen = 0;
    const job = this.job;
    this.job = null;
    this.pool.kill(this);
    if (job) this.pool.finish(job, { kind: 'failed', reason: OVERSIZE_ANSWER });
    this.pool.forget(this);
  }

  private onLine(line: string): void {
    let msg: { ready?: boolean; id?: number; out?: string; err?: string };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return;
    }
    if (msg.ready && !this.ready) {
      this.ready = true;
      this.settleReady(true, '');
      return;
    }
    const job = this.job;
    if (!job || msg.id !== job.id) return; // the answer to a request already given up
    this.job = null;
    this.pool.finish(job, { kind: 'done', out: String(msg.out ?? ''), err: String(msg.err ?? '') });
    this.pool.release(this);
  }

  private onExit(why: string): void {
    if (this.dead) return;
    this.dead = true;
    this.settleReady(false, why);
    const job = this.job;
    this.job = null;
    if (job) this.pool.finish(job, { kind: 'failed', reason: why });
    this.pool.forget(this);
  }
}

export class DeskWorkerPool {
  private readonly workers = new Set<DeskWorker>();
  private readonly idle: DeskWorker[] = [];
  private readonly queue: Job[] = [];
  private starting = 0;
  private nextId = 1;
  private disabledUntil = 0;
  private lastStartError = '';
  private readonly size: number;
  private readonly startTimeoutMs: number;
  private readonly maxRequests: number;
  private readonly cooldownMs: number;
  private readonly spawnFn: NonNullable<DeskWorkerPoolOptions['spawn']>;
  private readonly killFn: NonNullable<DeskWorkerPoolOptions['kill']>;
  private readonly timedOut: (ms: number) => string;

  private readonly opts: DeskWorkerPoolOptions;

  constructor(opts: DeskWorkerPoolOptions) {
    this.opts = opts;
    const fromEnv = Number.parseInt(process.env.RAT_DESK_WORKERS ?? '', 10);
    this.size = Math.max(1, Math.min(8, opts.size ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 2)));
    this.startTimeoutMs = opts.startTimeoutMs ?? 20_000;
    this.maxRequests = opts.maxRequests ?? 500;
    this.cooldownMs = opts.cooldownMs ?? 30_000;
    this.spawnFn = opts.spawn ?? spawnGroup;
    this.killFn = opts.kill ?? ((c) => killGroup(c));
    this.timedOut = opts.timedOutReason ?? ((ms) => `rat timed out after ${Math.round(ms / 100) / 10} s and was stopped.`);
  }

  /** Workers alive now (tests, health). */
  get alive(): number {
    return this.workers.size;
  }

  run(route: string, payload: unknown, timeoutMs: number, signal?: AbortSignal): Promise<DeskWorkerOutcome> {
    if (Date.now() < this.disabledUntil) {
      return Promise.resolve({ kind: 'unavailable', reason: this.lastStartError });
    }
    return new Promise((resolve) => {
      const job: Job = { id: this.nextId++, route, payload, timeoutMs, resolve, signal, settled: false };
      if (signal?.aborted) {
        resolve({ kind: 'failed', reason: 'Request cancelled by client' });
        return;
      }
      job.timer = setTimeout(() => this.giveUp(job, this.timedOut(timeoutMs)), timeoutMs);
      if (signal) {
        job.onAbort = () => this.giveUp(job, 'Request cancelled by client');
        signal.addEventListener('abort', job.onAbort, { once: true });
      }
      this.queue.push(job);
      this.pump();
    });
  }

  /** Stop every worker (server shutdown, tests). Queued requests fall back to spawning. */
  close(): void {
    for (const job of this.queue.splice(0)) this.finish(job, { kind: 'unavailable', reason: 'Desk worker pool closed.' });
    for (const w of [...this.workers]) this.kill(w);
  }

  finish(job: Job, outcome: DeskWorkerOutcome): void {
    if (job.settled) return;
    job.settled = true;
    if (job.timer) clearTimeout(job.timer);
    if (job.signal && job.onAbort) job.signal.removeEventListener('abort', job.onAbort);
    job.resolve(outcome);
  }

  release(w: DeskWorker): void {
    if (w.dead) return;
    if (w.served >= this.maxRequests || w.envKey !== envKey(process.env)) this.kill(w);
    else this.idle.push(w);
    this.pump();
  }

  forget(w: DeskWorker): void {
    this.workers.delete(w);
    const i = this.idle.indexOf(w);
    if (i >= 0) this.idle.splice(i, 1);
    this.pump();
  }

  kill(w: DeskWorker): void {
    try {
      this.killFn(w.child);
    } catch {
      // already gone
    }
    // Its 'exit' arrives later: take it out of use now.
    const i = this.idle.indexOf(w);
    if (i >= 0) this.idle.splice(i, 1);
    this.workers.delete(w);
  }

  private giveUp(job: Job, reason: string): void {
    if (job.settled) return;
    const queued = this.queue.indexOf(job);
    if (queued >= 0) this.queue.splice(queued, 1);
    for (const w of this.workers) {
      if (w.job === job) {
        w.job = null;
        this.kill(w); // as a spawned process: a request given up is stopped, and the worker is not left mid-route
      }
    }
    this.finish(job, { kind: 'failed', reason });
    this.pump();
  }

  private pump(): void {
    const key = envKey(process.env);
    while (this.queue.length > 0 && this.idle.length > 0) {
      const w = this.idle.shift()!;
      if (w.dead) continue;
      if (w.envKey !== key) {
        this.kill(w);
        continue;
      }
      w.send(this.queue.shift()!);
    }
    // Workers being started are in `workers` already; start more only for requests none of them will take.
    const more = Math.min(this.queue.length - this.starting, this.size - this.workers.size);
    for (let i = 0; i < more; i += 1) void this.startWorker(key);
  }

  private async startWorker(key: string): Promise<void> {
    this.starting += 1;
    let w: DeskWorker;
    try {
      const child = this.spawnFn(this.opts.pyBin, ['-u', '-m', 'rat.desk', '--serve'], {
        cwd: ROOT_DIR,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
      });
      w = new DeskWorker(this, child, key, this.startTimeoutMs);
    } catch (err) {
      this.starting -= 1;
      this.stepAside(err instanceof Error ? err.message : 'Desk worker could not start.');
      return;
    }
    this.workers.add(w);
    const ready = await w.whenReady();
    this.starting -= 1;
    if (!ready.ok) {
      this.kill(w);
      this.stepAside(ready.why);
      return;
    }
    this.idle.push(w);
    this.pump();
  }

  /** A worker could not start: spawn per request for a while, starting with what is queued now. */
  private stepAside(why: string): void {
    this.lastStartError = why;
    this.disabledUntil = Date.now() + this.cooldownMs;
    if (this.workers.size === 0) {
      for (const job of this.queue.splice(0)) this.finish(job, { kind: 'unavailable', reason: why });
    }
  }
}

/** Whether Desk routes may go to a worker: RAT_DESK_WORKER=0 (or off/false/no) turns it off. */
export function deskWorkerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.RAT_DESK_WORKER ?? '').trim().toLowerCase();
  return !['0', 'off', 'false', 'no'].includes(v);
}

/** Routes that may run longer than a worker should be held (an LLM call, a push) spawn per request. */
export const DESK_WORKER_MAX_TIMEOUT_MS = 20_000;
