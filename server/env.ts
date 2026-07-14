import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');

// Load local .env / .env.local without overwriting host-injected environment secrets
for (const envFile of ['.env', '.env.local']) {
  const envPath = path.join(ROOT_DIR, envFile);
  if (!fs.existsSync(envPath)) continue;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch {
    // Ignore unreadable local env file
  }
}

export const PORT = Number(process.env.PORT || 3000);
// Loopback by default, also for `NODE_ENV=production bun run start` on a laptop: the API can run agents and edit
// the repo and has no login. Cloud Run (K_SERVICE set) binds all interfaces so probes succeed; containers set HOST.
export function defaultHost(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOST?.trim() || (env.K_SERVICE ? '0.0.0.0' : '127.0.0.1');
}
export const HOST = defaultHost();
export const MODEL = 'gemini-4-hydrogen';
export const FREE_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

// Only real read-only subcommands of `python -m rat` (rat/cli.py). Anything else is an argparse error there;
// `/rat search`, `dedup`, `tools` and `help` run in the browser (BROWSER_ONLY_COMMANDS in slashCommands.ts).
export const ALLOWED_RAT_COMMANDS = new Set(['status', 'vitals', 'efficiency', 'history']);

export const JSON_VIEW_COMMANDS = new Set(['runs', 'papers', 'label', 'labels', 'tool', 'tasks']);

export const ALLOWED_RAT_CORE_AGENTS = new Set([
  'agy-claude',
  'agy-gemini',
  'agy-orch',
  'agy-cheap',
  'claude',
  'gemini',
  'ollama',
]);

export const ALLOWED_RAT_MODES = new Set(['build', 'plan', 'architect', 'ask']);
export const ALLOWED_RAT_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
export const SAFE_MODEL_SLUG_RE = /^[a-zA-Z0-9._:/-]{1,80}$/;
export const SAFE_TASK_ID_RE = /^[a-zA-Z0-9_.-]{1,120}$/;

/**
 * Resolve a relative filename and verify it stays strictly within ROOT_DIR.
 */
export function resolveContainedPath(relativePath: string): string {
  const resolved = path.resolve(ROOT_DIR, relativePath);
  if (resolved !== ROOT_DIR && !resolved.startsWith(ROOT_DIR + path.sep)) {
    throw new Error(`Path "${relativePath}" escapes workspace root.`);
  }
  return resolved;
}
