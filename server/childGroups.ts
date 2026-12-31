import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithoutStdio,
} from 'node:child_process';

// A rat run starts agent CLIs of its own. Killing only the Python process left them running (and
// spending) after a timeout or a cancelled request. On POSIX each child gets its own process group,
// and a kill ends the whole group: SIGTERM first, SIGKILL if it is still there after a grace period.
// Windows has no process groups to signal: there the whole tree is ended with `taskkill /PID <pid> /T /F`
// (run directly, no shell), before the leader, since /T finds the children through it.

type ExecFileLike = (file: string, args: string[], opts: { windowsHide: boolean }, cb: (err: Error | null) => void) => unknown;
type ExecFileSyncLike = (file: string, args: string[], opts: { windowsHide: boolean; timeout: number; stdio: 'ignore' }) => unknown;

/** The platform and the exec functions used to end a process tree; tests replace them (no Windows here). */
const host: { platform: NodeJS.Platform; execFile: ExecFileLike; execFileSync: ExecFileSyncLike } = {
  platform: process.platform,
  execFile: execFile as unknown as ExecFileLike,
  execFileSync: execFileSync as unknown as ExecFileSyncLike,
};

/** Tests only: act as `platform`, running taskkill through the given functions. Returns a function that undoes it. */
export function setTreeKillHostForTests(over: Partial<typeof host>): () => void {
  const saved = { ...host };
  Object.assign(host, over);
  return () => Object.assign(host, saved);
}

const isWindows = () => host.platform === 'win32';
const live = new Set<ChildProcessWithoutNullStreams>();
let exitHookInstalled = false;

export const taskkillArgs = (pid: number): string[] => ['/PID', String(pid), '/T', '/F'];

function signalGroup(child: ChildProcessWithoutNullStreams, sig: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (isWindows() && child.pid) {
    // Ends the agent CLIs the child started too; child.kill() alone ended only the child.
    host.execFile('taskkill', taskkillArgs(child.pid), { windowsHide: true }, (err) => {
      if (err && child.exitCode === null && child.signalCode === null) {
        try {
          child.kill(sig); // taskkill missing or refused: at least the child itself ends
        } catch {
          // already gone
        }
      }
    });
    return;
  }
  try {
    if (child.pid) process.kill(-child.pid, sig);
    else child.kill(sig);
  } catch {
    // already gone
  }
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // Detached groups no longer get the terminal's Ctrl-C, so end them when the server exits.
  process.on('exit', () => {
    for (const child of live) {
      if (isWindows() && child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          // 'exit' runs no more callbacks: taskkill has to finish here.
          host.execFileSync('taskkill', taskkillArgs(child.pid), { windowsHide: true, timeout: 2000, stdio: 'ignore' });
        } catch {
          child.kill('SIGKILL');
        }
      } else signalGroup(child, 'SIGKILL');
    }
  });
}

export function spawnGroup(
  cmd: string,
  args: string[],
  opts: SpawnOptionsWithoutStdio
): ChildProcessWithoutNullStreams {
  installExitHook();
  const child = spawn(cmd, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'], detached: !isWindows() });
  live.add(child);
  child.on('exit', () => live.delete(child));
  child.on('error', () => live.delete(child));
  // A child that exits before reading its stdin (an import error) makes our write fail with
  // EPIPE. Unhandled, that error ends the whole server; the exit code already reports the failure.
  child.stdin.on('error', () => {});
  return child;
}

export function killGroup(child: ChildProcessWithoutNullStreams, graceMs = 2000): void {
  signalGroup(child, 'SIGTERM');
  // The group may outlive its leader (a grandchild that ignores SIGTERM), so always follow up.
  const t = setTimeout(() => {
    if (!isWindows() && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // group gone
      }
    } else {
      signalGroup(child, 'SIGKILL'); // Windows: taskkill /T /F again, for a tree the first one could not end
    }
  }, graceMs);
  t.unref();
}

export function killAllGroups(): void {
  for (const child of [...live]) killGroup(child, 1000);
}

export interface GroupRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Set when the command could not start (ENOENT, EACCES). */
  spawnError?: NodeJS.ErrnoException;
}

/**
 * execFile, but the command runs in its own process group: a timeout ends the command and
 * every process it started, not just the leader. Output is decoded as UTF-8 and capped.
 */
export function runGroup(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; maxBuffer?: number }
): Promise<GroupRunResult> {
  const cap = opts.maxBuffer ?? 2 * 1024 * 1024;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (r: GroupRunResult) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawnGroup(cmd, args, { cwd: opts.cwd, env: opts.env });
    } catch (err) {
      finish({ code: null, stdout, stderr, timedOut, spawnError: err as NodeJS.ErrnoException });
      return;
    }
    child.stdin.end();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      if (stdout.length < cap) stdout += c;
    });
    child.stderr.on('data', (c: string) => {
      stderr += c;
      if (stderr.length > cap) stderr = stderr.slice(-cap);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, 500);
    }, opts.timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      finish({ code: null, stdout, stderr, timedOut, spawnError: err });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ code, stdout, stderr, timedOut });
    });
  });
}
