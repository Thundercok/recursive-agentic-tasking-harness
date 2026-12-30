import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { killGroup, spawnGroup } from './childGroups.ts';
import { ROOT_DIR } from './env.ts';
import { pythonArgs, type DeskRoute } from './ratCoreExecutors.ts';

export interface ActiveTreeRunner {
  treeId: string;
  startedAt: number;
  child: ChildProcessWithoutNullStreams;
}

export interface TreeRunnerSpawnOptions {
  pyBin: string;
  /** A rat/desk route (`python -m rat.desk`) or, as before, a script (`python -c`). */
  script: string | DeskRoute;
  stdinPayload: Record<string, unknown>;
  /** Called once when the runner ends, however it ends: what it wrote is on disk by then. */
  onExit?: () => void;
}

export interface TreeRunnerManagerDeps {
  spawn?: (
    command: string,
    args: string[],
    opts: { cwd: string; env: NodeJS.ProcessEnv }
  ) => ChildProcessWithoutNullStreams;
  kill?: (child: ChildProcessWithoutNullStreams) => void;
}

export interface StartResumeResult {
  ok: boolean;
  statusCode: number;
  error?: string;
}

export interface TreeRunnerManager {
  isRunning: (treeId: string) => boolean;
  getActiveTreeIds: () => string[];
  startResume: (treeId: string, opts: TreeRunnerSpawnOptions) => StartResumeResult;
  cancelTree: (treeId: string) => boolean;
  cancelAll: () => void;
}

/**
 * Tracks long-running Python `/tree` resume processes spawned by the Web Desk so:
 * 1. Only one runner can execute a given tree at a time (prevents concurrent disk writes).
 * 2. Pause/Cancel from a tablet immediately kills the subprocess group.
 * 3. `GET /api/rat-core/trees/:id` can report `webManagedRunning` accurately.
 */
export function createTreeRunnerManager(deps: TreeRunnerManagerDeps = {}): TreeRunnerManager {
  const spawnFn = deps.spawn ?? spawnGroup;
  const killFn = deps.kill ?? killGroup;
  const active = new Map<string, ActiveTreeRunner>();

  function isRunning(treeId: string): boolean {
    return active.has(treeId);
  }

  function getActiveTreeIds(): string[] {
    return Array.from(active.keys());
  }

  function startResume(treeId: string, opts: TreeRunnerSpawnOptions): StartResumeResult {
    if (active.has(treeId)) {
      return {
        ok: false,
        statusCode: 409,
        error: `Tree "${treeId}" is already running.`,
      };
    }

    try {
      const child = spawnFn(opts.pyBin, ['-u', ...pythonArgs(opts.script)], {
        cwd: ROOT_DIR,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
      });

      const entry: ActiveTreeRunner = {
        treeId,
        startedAt: Date.now(),
        child,
      };
      active.set(treeId, entry);

      let ended = false;
      const cleanup = () => {
        if (active.get(treeId) === entry) {
          active.delete(treeId);
        }
        if (!ended) {
          ended = true;
          opts.onExit?.();
        }
      };

      child.on('exit', cleanup);
      child.on('close', cleanup);
      child.on('error', cleanup);
      // Drain stdout/stderr so the background child never blocks on a full pipe buffer.
      child.stdout?.resume();
      child.stderr?.resume();

      child.stdin.write(JSON.stringify(opts.stdinPayload));
      child.stdin.end();

      return { ok: true, statusCode: 202 };
    } catch (err) {
      active.delete(treeId);
      return {
        ok: false,
        statusCode: 503,
        error: err instanceof Error ? err.message : 'Could not start tree runner.',
      };
    }
  }

  function cancelTree(treeId: string): boolean {
    const entry = active.get(treeId);
    if (!entry) return false;
    active.delete(treeId);
    try {
      killFn(entry.child);
    } catch {
      // ignore if process already exited
    }
    return true;
  }

  function cancelAll(): void {
    for (const [treeId, entry] of active.entries()) {
      active.delete(treeId);
      try {
        killFn(entry.child);
      } catch {
        // ignore
      }
    }
  }

  return {
    isRunning,
    getActiveTreeIds,
    startResume,
    cancelTree,
    cancelAll,
  };
}

export const defaultTreeRunnerManager = createTreeRunnerManager();
