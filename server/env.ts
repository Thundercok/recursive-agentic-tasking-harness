import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');

const DOTENV_LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

function unquoteDotEnv(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"')) {
    let out = '';
    for (let i = 1; i < v.length && v[i] !== '"'; i += 1) {
      if (v[i] === '\\' && i + 1 < v.length) {
        i += 1;
        out += v[i] === 'n' ? '\n' : v[i] === 't' ? '\t' : v[i];
      } else {
        out += v[i];
      }
    }
    return out;
  }
  if (v.startsWith("'")) {
    const end = v.indexOf("'", 1);
    return end > 0 ? v.slice(1, end) : v.slice(1);
  }
  return v.split(/\s+#/, 1)[0].trim();
}

/**
 * KEY=VALUE lines read the way rat/envfile.py reads them (and writes them with /env set):
 * optional `export `, quotes with escapes, trailing # comments, and the last line of a
 * repeated key wins.
 */
export function parseDotEnv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.trimStart().startsWith('#')) continue;
    const m = DOTENV_LINE_RE.exec(line);
    if (m) out.set(m[1], unquoteDotEnv(m[2]));
  }
  return out;
}

/** Later files override earlier ones (.env.local over .env); the host environment overrides both. */
export function applyDotEnvFiles(texts: string[], env: NodeJS.ProcessEnv = process.env): void {
  const hostKeys = new Set(Object.keys(env));
  for (const text of texts) {
    for (const [key, value] of parseDotEnv(text)) {
      if (!hostKeys.has(key)) env[key] = value;
    }
  }
}

// Load local .env / .env.local without overwriting host-injected environment secrets
{
  const texts: string[] = [];
  for (const envFile of ['.env', '.env.local']) {
    try {
      texts.push(fs.readFileSync(path.join(ROOT_DIR, envFile), 'utf8'));
    } catch {
      // Missing or unreadable local env file
    }
  }
  applyDotEnvFiles(texts);
}

/**
 * PORT as a listen port. `Number("abc")` is NaN and Node then refused to start with a RangeError and a
 * stack trace that never named the variable; this says which value is wrong.
 */
export function parsePort(raw: string | undefined): number {
  const v = (raw ?? '').trim();
  if (!v) return 3000;
  const n = /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`PORT="${raw}" is not a port number. Set PORT to a whole number between 0 and 65535, e.g. PORT=3000.`);
  }
  return n;
}

/** RAT's state folder (chats, attachments, run log), as rat/config.py finds it. */
export function ratStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.RAT_STATE_DIR || env.WAKEUP_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'rat');
}

export const PORT = (() => {
  try {
    return parsePort(process.env.PORT);
  } catch {
    return NaN; // startServer() reports it with parsePort's message
  }
})();
// Loopback by default, also for `NODE_ENV=production bun run start` on a laptop: the API can run agents and edit
// the repo and has no login. Cloud Run (K_SERVICE set) binds all interfaces so probes succeed; containers set HOST.
export function defaultHost(env: NodeJS.ProcessEnv = process.env): string {
  return env.HOST?.trim() || (env.K_SERVICE ? '0.0.0.0' : '127.0.0.1');
}
export const HOST = defaultHost();
export const MODEL = 'gemini-4-hydrogen';
export const FREE_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
export const DEFAULT_LOCAL_MODEL = 'mesakh123/nemotron-3.5-bolt-abliterated:e4b';

export function localOllamaModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.RAT_LOCAL_MODEL?.trim() || env.WAKEUP_LOCAL_MODEL?.trim() || DEFAULT_LOCAL_MODEL;
}

// Only real read-only subcommands of `python -m rat` (rat/cli.py). Anything else is an argparse error there;
// `/rat search`, `dedup`, `tools` and `help` run in the browser (BROWSER_ONLY_COMMANDS in slashCommands.ts).
export const ALLOWED_RAT_COMMANDS = new Set(['status', 'vitals', 'efficiency', 'history']);

export const ALLOWED_RAT_CORE_AGENTS = new Set([
  'agy-claude',
  'agy-gemini',
  'agy-orch',
  'agy-cheap',
  'claude',
  'codex',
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

/**
 * Where a Web Desk state file (.rat_workspace.json, .rat_stub_mode.json) lives: the repo
 * root, except under `node --test`, where a run-private temp folder keeps the test suite from
 * overwriting the user's workspace or flipping their stub-mode switch.
 */
export function webStateFile(name: string): string {
  if (process.env.NODE_TEST_CONTEXT) {
    const dir = path.join(os.tmpdir(), `rat-web-test-${process.pid}`);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, path.basename(name));
  }
  return resolveContainedPath(name);
}
