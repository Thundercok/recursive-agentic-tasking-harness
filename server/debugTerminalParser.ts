import path from 'node:path';

export const ALLOWED_DEBUG_BINARIES = new Set([
  'git',
  'ls',
  'pwd',
  'cat',
  'head',
  'tail',
  'grep',
  'rg',
  'find',
  'wc',
  'stat',
  'tree',
  'which',
  'node',
  'npm',
  'npx',
  'bun',
  'tsx',
  'tsc',
  'vite',
  'python',
  'python3',
  'pytest',
  'uv',
  'p',
  'echo',
  'uname',
  'whoami',
  'ps',
  'df',
  'du',
  'env',
  'date',
  'sed',
  'awk',
  'sort',
  'uniq',
  'cut',
  'diff',
]);

export const DEBUG_BUILTIN_COMMANDS = new Set(['cd', 'pwd', 'clear', 'help']);

export const MAX_COMMAND_LENGTH = 1024;
export const MAX_ARG_COUNT = 48;

const SAFE_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'TERM',
  'COLORTERM',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'AGENT_P_STATE_DIR',
  'VIRTUAL_ENV',
  'CONDA_PREFIX',
  'PYTHONPATH',
];

export type TokenizeResult =
  | { ok: true; tokens: string[] }
  | { ok: false; error: string };

/**
 * Tokenize a single developer command string into argv without invoking a shell.
 * Supports single quotes, double quotes, and backslash escapes; explicitly rejects
 * shell control operators (`;`, `&&`, `||`, `|`, `` ` ``, `$(`, `>`, `<`, newlines, NUL).
 */
export function tokenizeDebugCommand(raw: string): TokenizeResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Command must be a string.' };
  }
  if (raw.includes('\0') || raw.includes('\n') || raw.includes('\r')) {
    return { ok: false, error: 'Multi-line commands and control bytes are not allowed.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Command is empty.' };
  }
  if (trimmed.length > MAX_COMMAND_LENGTH) {
    return { ok: false, error: `Command exceeds ${MAX_COMMAND_LENGTH} character limit.` };
  }

  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    const next = trimmed[i + 1];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === '\\' && next && (next === '"' || next === '\\' || next === ' ')) {
        current += next;
        i += 1;
        continue;
      }
      if (ch === '`' || (ch === '$' && next === '(')) {
        return {
          ok: false,
          error: 'Shell command substitution (`...` or $(...)) is disabled in the debug terminal.',
        };
      }
      current += ch;
      continue;
    }

    // Outside quotes: reject shell chaining, pipes, subshells, and redirections
    if (ch === ';' || ch === '|' || ch === '&' || ch === '>' || ch === '<' || ch === '`') {
      return {
        ok: false,
        error: `Shell operator "${ch}" is disabled. Run one allowlisted command at a time.`,
      };
    }
    if (ch === '$' && next === '(') {
      return {
        ok: false,
        error: 'Shell command substitution $(...) is disabled in the debug terminal.',
      };
    }

    if (ch === ' ' || ch === '\t') {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (ch === '\\') {
      if (i + 1 >= trimmed.length) {
        return { ok: false, error: 'Trailing backslash escape is incomplete.' };
      }
      current += trimmed[i + 1];
      hasToken = true;
      i += 1;
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (quote !== null) {
    return { ok: false, error: `Unclosed ${quote} quote in command.` };
  }
  if (hasToken) {
    tokens.push(current);
  }
  if (tokens.length === 0) {
    return { ok: false, error: 'Command is empty.' };
  }
  if (tokens.length > MAX_ARG_COUNT) {
    return { ok: false, error: `Too many arguments (max ${MAX_ARG_COUNT}).` };
  }

  return { ok: true, tokens };
}

export type ParsedDebugCommand =
  | { ok: true; kind: 'builtin'; name: 'cd' | 'pwd' | 'clear' | 'help'; args: string[] }
  | { ok: true; kind: 'exec'; binary: string; args: string[] }
  | { ok: false; error: string };

/**
 * Parse and validate a developer terminal command against built-ins and the binary allowlist.
 */
export function parseDebugCommand(raw: string): ParsedDebugCommand {
  const tokenized = tokenizeDebugCommand(raw);
  if (!tokenized.ok) return tokenized;

  const [cmd, ...args] = tokenized.tokens;
  if (!cmd) {
    return { ok: false, error: 'Command is empty.' };
  }

  if (cmd === 'cd' || cmd === 'pwd' || cmd === 'clear' || cmd === 'help') {
    return { ok: true, kind: 'builtin', name: cmd, args };
  }

  // Disallow path-qualified binaries like /bin/sh or ./script
  if (cmd.includes('/') || cmd.includes('\\')) {
    return {
      ok: false,
      error: `Direct binary paths ("${cmd}") are not allowed. Use an allowlisted command name.`,
    };
  }

  if (!ALLOWED_DEBUG_BINARIES.has(cmd)) {
    return {
      ok: false,
      error: `Command "${cmd}" is not in the dev debug allowlist. Run "help" to see supported commands.`,
    };
  }

  return { ok: true, kind: 'exec', binary: cmd, args };
}

export type ResolvedDebugCwd =
  | { ok: true; absPath: string; relPath: string }
  | { ok: false; error: string };

/**
 * Resolve a working directory strictly inside `rootDir` using a trailing `path.sep` boundary check.
 */
export function resolveDebugCwd(
  currentRelCwd: string | undefined,
  target: string | undefined,
  rootDir: string
): ResolvedDebugCwd {
  const normalizedRoot = path.resolve(rootDir);
  const rawCurrent = typeof currentRelCwd === 'string' && currentRelCwd.trim() ? currentRelCwd.trim() : '.';

  if (rawCurrent.includes('\0') || (target && target.includes('\0'))) {
    return { ok: false, error: 'Invalid directory path.' };
  }

  // First ensure currentRelCwd stays inside rootDir
  const baseAbs = path.resolve(normalizedRoot, rawCurrent);
  if (baseAbs !== normalizedRoot && !baseAbs.startsWith(normalizedRoot + path.sep)) {
    return { ok: false, error: 'Current working directory escapes workspace root.' };
  }

  let nextAbs = baseAbs;
  if (target !== undefined) {
    const trimmedTarget = target.trim();
    if (!trimmedTarget || trimmedTarget === '~') {
      nextAbs = normalizedRoot;
    } else if (path.isAbsolute(trimmedTarget)) {
      return { ok: false, error: 'Absolute paths are not allowed; stay inside the workspace root.' };
    } else {
      nextAbs = path.resolve(baseAbs, trimmedTarget);
    }
  }

  if (nextAbs !== normalizedRoot && !nextAbs.startsWith(normalizedRoot + path.sep)) {
    return { ok: false, error: 'Directory escapes workspace root.' };
  }

  const rel = path.relative(normalizedRoot, nextAbs) || '.';
  return { ok: true, absPath: nextAbs, relPath: rel };
}

/**
 * Build a sanitized environment for dev terminal subprocesses, copying only safe non-secret
 * runtime variables so server secrets (API keys, tokens, credentials) never enter child processes.
 */
export function buildSanitizedDebugEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {
    NO_COLOR: '1',
    CI: '1',
    TERM: 'dumb',
  };
  for (const key of SAFE_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === 'string' && val.length > 0) {
      clean[key] = val;
    }
  }
  return clean;
}

/**
 * Strip ANSI/VT100 terminal escape codes for clean plain-text rendering.
 */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '');
}
