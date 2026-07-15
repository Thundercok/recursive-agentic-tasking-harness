import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';

// A rat run starts agent CLIs of its own. Killing only the Python process left them running (and
// spending) after a timeout or a cancelled request. Each child gets its own process group, and a
// kill ends the whole group: SIGTERM first, SIGKILL if it is still there after a grace period.

const GROUPS = process.platform !== 'win32';
const live = new Set<ChildProcessWithoutNullStreams>();
let exitHookInstalled = false;

function signalGroup(child: ChildProcessWithoutNullStreams, sig: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (GROUPS && child.pid) process.kill(-child.pid, sig);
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
    for (const child of live) signalGroup(child, 'SIGKILL');
  });
}

export function spawnGroup(
  cmd: string,
  args: string[],
  opts: SpawnOptionsWithoutStdio
): ChildProcessWithoutNullStreams {
  installExitHook();
  const child = spawn(cmd, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'], detached: GROUPS });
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
    if (GROUPS && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // group gone
      }
    } else {
      signalGroup(child, 'SIGKILL');
    }
  }, graceMs);
  t.unref();
}

export function killAllGroups(): void {
  for (const child of [...live]) killGroup(child, 1000);
}
