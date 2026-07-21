/**
 * Shared Token Diet Engine (Web Desk + Express server)
 *
 * Implements three deterministic, zero-LLM-overhead strategies:
 * 1. Prompt-cache friendly layout & session content-hash deduplication
 * 2. Multi-language symbol slicing & outline condensation (TS, JS, Rust, Go, Python)
 * 3. Automatic structural tool-output & log compression
 */

export type DietStrategyId = 'cache_dedup' | 'code_slice' | 'log_compress' | 'compaction';

export type SupportedCodeLanguage = 'typescript' | 'javascript' | 'rust' | 'go' | 'python' | 'log' | 'text';

export interface TokenDietEvent {
  id: string;
  timestamp: string;
  strategy: DietStrategyId;
  label: string;
  original_tokens: number;
  compressed_tokens: number;
  saved_tokens: number;
  language?: string;
  preview_note?: string;
}

export interface TokenDietLedger {
  lean_saved_tokens: number;
  cache_read_tokens: number;
  dedup_saved_tokens: number;
  slice_saved_tokens: number;
  radar_saved_tokens: number;
  log_compress_saved_tokens: number;
  local_intercept_saved_tokens: number;
  handoff_saved_tokens: number;
  baseline_input_tokens: number;
  total_saved_tokens: number;
  diet_paused: boolean;
  recent_events: TokenDietEvent[];
}

export interface DietBreakdownGroup {
  id: DietStrategyId;
  label: string;
  shortLabel: string;
  tokens: number;
  sharePct: number;
}

export interface DietSummaryView {
  totalSavedTokens: number;
  savingsPct: number | null;
  groups: DietBreakdownGroup[];
  recentEvents: TokenDietEvent[];
  dietPaused: boolean;
}

export interface CodeSymbolSpan {
  qualname: string;
  shortName: string;
  kind: string;
  startLine: number;
  endLine: number;
  signature: string;
}

export interface LogCompressionOutput {
  text: string;
  compressed: boolean;
  originalTokens: number;
  compressedTokens: number;
  savedTokens: number;
  note: string;
  foldedPassing: number;
  collapsedRepeats: number;
  omittedLines: number;
}

export interface ChatTurnDietResult {
  systemInstruction: string;
  contents: Array<{
    role: 'user' | 'model';
    parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
  }>;
  bypassed: boolean;
  totalSavedTokens: number;
  dedupSavedTokens: number;
  sliceSavedTokens: number;
  logSavedTokens: number;
  baselineInputTokens: number;
  events: TokenDietEvent[];
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

/** Fast deterministic FNV-1a 64-bit-like hex digest (works identically in Node & browser). */
export function fingerprintText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(4, '0').slice(0, 4)}`;
}

export function detectCodeLanguage(filename: string): SupportedCodeLanguage {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'javascript';
  }
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.log') || lower.endsWith('.out')) return 'log';
  return 'text';
}

// ── Strategy 2: Multi-Language Code Slicing (TS, JS, Rust, Go, Python) ──

const TS_DECLS: Array<[string, RegExp]> = [
  ['function', /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/],
  ['class', /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/],
  ['interface', /^(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/],
  ['type', /^(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]+>)?\s*=/],
  ['enum', /^(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/],
  [
    'const',
    /^(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=>/,
  ],
];

const TS_METHOD_RE =
  /^(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]+>)?\s*\([^)]*\)\s*(?::[^{=]+)?\{/;
const TS_SKIP_METHODS = new Set(['if', 'for', 'while', 'switch', 'catch', 'else', 'return', 'new', 'function', 'class']);

const RUST_DECLS: Array<[string, RegExp]> = [
  ['fn', /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b/],
  ['struct', /^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)\b/],
  ['enum', /^(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][A-Za-z0-9_]*)\b/],
  ['trait', /^(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_][A-Za-z0-9_]*)\b/],
  ['impl', /^(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[A-Za-z0-9_:<>]+\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/],
  ['mod', /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/],
];

const GO_FUNC_RE =
  /^func\s+(?:\(\s*[A-Za-z_][A-Za-z0-9_]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\])?\s*\(/;
const GO_TYPE_RE = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/;
const PY_DECL_RE = /^(\s*)(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b/;

interface ScanState {
  inBlockComment: boolean;
  // Inside a `template` that started on an earlier line.
  inTemplate: boolean;
}

const RUST_CHAR_LITERAL_RE = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|.)|[^'\\])'/;

function stripLineCommentsAndStrings(
  line: string,
  state: ScanState,
  rust = false,
): { clean: string; state: ScanState } {
  let out = '';
  let inStr: string | null = state.inTemplate ? '`' : null;
  let block = state.inBlockComment;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const nxt = line[i + 1] ?? '';
    if (block) {
      if (ch === '*' && nxt === '/') {
        block = false;
        i += 1;
      }
      continue;
    }
    if (inStr) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '/' && nxt === '/') break;
    if (ch === '/' && nxt === '*') {
      block = true;
      i += 1;
      continue;
    }
    if (ch === "'" && rust) {
      // 'a and 'static are lifetimes; only 'x' / '\n' are char literals.
      const lit = RUST_CHAR_LITERAL_RE.exec(line.slice(i));
      if (lit) i += lit[0].length - 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    out += ch;
  }
  // Quoted strings end with their line; template literals may run on.
  return { clean: out, state: { inBlockComment: block, inTemplate: inStr === '`' } };
}

function findBraceBlockEnd(lines: string[], startIdx: number, maxScan = 600, rust = false): number {
  let depth = 0;
  let parens = 0;
  let sawOpen = false;
  let state: ScanState = { inBlockComment: false, inTemplate: false };
  const limit = Math.min(lines.length, startIdx + maxScan);
  for (let idx = startIdx; idx < limit; idx += 1) {
    const res = stripLineCommentsAndStrings(lines[idx], state, rust);
    state = res.state;
    for (const ch of res.clean) {
      if (ch === '(') {
        parens += 1;
      } else if (ch === ')') {
        if (parens > 0) parens -= 1;
      } else if (parens > 0 && !sawOpen) {
        // Braces inside the parameter list ({ title }: Props) are not the body.
        continue;
      } else if (ch === '{') {
        depth += 1;
        sawOpen = true;
      } else if (ch === '}') {
        if (depth > 0) depth -= 1;
        if (sawOpen && depth === 0) return idx + 1;
      }
    }
    if (!sawOpen && res.clean.trimEnd().endsWith(';')) return idx + 1;
    if (!sawOpen && idx - startIdx >= 6 && !res.clean.trim()) return idx;
  }
  return Math.min(lines.length, startIdx + 1);
}

function parsePythonSymbols(lines: string[]): CodeSymbolSpan[] {
  const syms: CodeSymbolSpan[] = [];
  let currentClass: { name: string; indent: number } | null = null;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const m = PY_DECL_RE.exec(lines[idx]);
    if (!m) continue;
    const indent = m[1].length;
    const kind = m[2];
    const name = m[3];
    if (currentClass && indent <= currentClass.indent) {
      currentClass = null;
    }
    let endLine = idx + 1;
    for (let j = idx + 1; j < lines.length; j += 1) {
      const ln = lines[j];
      if (!ln.trim() || ln.trimStart().startsWith('#')) continue;
      const curIndent = ln.length - ln.trimStart().length;
      if (curIndent <= indent) break;
      endLine = j + 1;
    }
    const qualname = currentClass && indent > currentClass.indent ? `${currentClass.name}.${name}` : name;
    syms.push({
      qualname,
      shortName: name,
      kind,
      startLine: idx + 1,
      endLine,
      signature: lines[idx].trim().slice(0, 80),
    });
    if (kind === 'class' && indent === 0) {
      currentClass = { name, indent };
    }
  }
  return syms;
}

export function extractCodeSymbols(source: string, language: SupportedCodeLanguage): CodeSymbolSpan[] {
  const lines = source.split(/\r?\n/);
  if (lines.length === 0) return [];
  if (language === 'python') return parsePythonSymbols(lines);
  if (language !== 'typescript' && language !== 'javascript' && language !== 'rust' && language !== 'go') {
    return [];
  }

  const syms: CodeSymbolSpan[] = [];
  const containers: Array<{ name: string; depth: number }> = [];
  const rust = language === 'rust';
  let scan: ScanState = { inBlockComment: false, inTemplate: false };
  let depth = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    const stripped = raw.trim();
    const inBlock = scan.inBlockComment || scan.inTemplate;
    const res = stripLineCommentsAndStrings(raw, scan, rust);
    const depthBefore = depth;

    while (containers.length > 0 && depthBefore < containers[containers.length - 1].depth) {
      containers.pop();
    }

    if (!inBlock && stripped && !stripped.startsWith('//') && !stripped.startsWith('/*') && !stripped.startsWith('*')) {
      if (language === 'typescript' || language === 'javascript') {
        if (depthBefore === 0) {
          for (const [kind, pat] of TS_DECLS) {
            const m = pat.exec(stripped);
            if (m) {
              const name = m[1];
              const endLine = findBraceBlockEnd(lines, idx, 600, rust);
              syms.push({
                qualname: name,
                shortName: name,
                kind,
                startLine: idx + 1,
                endLine,
                signature: stripped.slice(0, 80),
              });
              if (kind === 'class') containers.push({ name, depth: depthBefore + 1 });
              break;
            }
          }
        } else if (containers.length > 0 && depthBefore === containers[containers.length - 1].depth) {
          const mMeth = TS_METHOD_RE.exec(stripped);
          if (mMeth && !TS_SKIP_METHODS.has(mMeth[1])) {
            const parent = containers[containers.length - 1].name;
            syms.push({
              qualname: `${parent}.${mMeth[1]}`,
              shortName: mMeth[1],
              kind: 'method',
              startLine: idx + 1,
              endLine: findBraceBlockEnd(lines, idx, 600, rust),
              signature: stripped.slice(0, 80),
            });
          }
        }
      } else if (language === 'rust') {
        if (depthBefore === 0) {
          for (const [kind, pat] of RUST_DECLS) {
            const m = pat.exec(stripped);
            if (m) {
              const name = m[1];
              const endLine = findBraceBlockEnd(lines, idx, 600, rust);
              syms.push({
                qualname: kind === 'impl' ? `impl:${name}` : name,
                shortName: name,
                kind,
                startLine: idx + 1,
                endLine,
                signature: stripped.slice(0, 80),
              });
              if (kind === 'impl' || kind === 'trait' || kind === 'mod') {
                containers.push({ name, depth: depthBefore + 1 });
              }
              break;
            }
          }
        } else if (containers.length > 0 && depthBefore === containers[containers.length - 1].depth) {
          const mFn = RUST_DECLS[0][1].exec(stripped);
          if (mFn) {
            const parent = containers[containers.length - 1].name;
            syms.push({
              qualname: `${parent}.${mFn[1]}`,
              shortName: mFn[1],
              kind: 'fn',
              startLine: idx + 1,
              endLine: findBraceBlockEnd(lines, idx, 600, rust),
              signature: stripped.slice(0, 80),
            });
          }
        }
      } else if (language === 'go' && depthBefore === 0) {
        const mFn = GO_FUNC_RE.exec(stripped);
        if (mFn) {
          const recv = mFn[1];
          const fnName = mFn[2];
          syms.push({
            qualname: recv ? `${recv}.${fnName}` : fnName,
            shortName: fnName,
            kind: 'func',
            startLine: idx + 1,
            endLine: findBraceBlockEnd(lines, idx, 600, rust),
            signature: stripped.slice(0, 80),
          });
        } else {
          const mTy = GO_TYPE_RE.exec(stripped);
          if (mTy) {
            syms.push({
              qualname: mTy[1],
              shortName: mTy[1],
              kind: 'type',
              startLine: idx + 1,
              endLine: findBraceBlockEnd(lines, idx, 600, rust),
              signature: stripped.slice(0, 80),
            });
          }
        }
      }
    }

    scan = res.state;
    for (const ch of res.clean) {
      if (ch === '{') depth += 1;
      else if (ch === '}' && depth > 0) depth -= 1;
    }
  }

  return syms;
}

export function sliceCodeToOutline(
  source: string,
  filename: string,
  promptText: string,
  opts?: { minLinesToCondense?: number; maxBodies?: number }
): { text: string; sliced: boolean; originalTokens: number; compressedTokens: number; savedTokens: number; note: string; language: SupportedCodeLanguage } {
  const language = detectCodeLanguage(filename);
  const originalTokens = estimateTokens(source);
  const lines = source.split(/\r?\n/);
  const minLines = opts?.minLinesToCondense ?? 110;
  const maxBodies = opts?.maxBodies ?? 2;

  if (
    (language !== 'typescript' &&
      language !== 'javascript' &&
      language !== 'rust' &&
      language !== 'go' &&
      language !== 'python') ||
    lines.length < minLines
  ) {
    return { text: source, sliced: false, originalTokens, compressedTokens: originalTokens, savedTokens: 0, note: '', language };
  }

  const syms = extractCodeSymbols(source, language);
  if (syms.length === 0) {
    return { text: source, sliced: false, originalTokens, compressedTokens: originalTokens, savedTokens: 0, note: '', language };
  }

  const promptWords = new Set(
    (promptText.toLowerCase().match(/[a-z_][a-z0-9_]{2,}/g) ?? []).map((w) => w.toLowerCase())
  );

  const outline: string[] = [`[${language} outline: ${lines.length} lines · ${syms.length} symbols]`];
  const matchedBodies: string[] = [];

  for (const sym of syms) {
    const indent = sym.qualname.includes('.') ? '    ' : '  ';
    outline.push(`${indent}${sym.kind} ${sym.qualname}  L${sym.startLine}-${sym.endLine}  | ${sym.signature.slice(0, 68)}`);
    if (
      matchedBodies.length < maxBodies &&
      (promptWords.has(sym.shortName.toLowerCase()) || promptWords.has(sym.qualname.toLowerCase()))
    ) {
      const capEnd = Math.min(lines.length, sym.endLine, sym.startLine + 100);
      const snippet = lines
        .slice(sym.startLine - 1, capEnd)
        .map((ln, i) => `L${sym.startLine + i}: ${ln}`)
        .join('\n');
      matchedBodies.push(`// ${sym.qualname} (L${sym.startLine}-${sym.endLine})\n${snippet}`);
    }
  }

  if (matchedBodies.length > 0) {
    outline.push('\n[Matched Symbol Bodies]', ...matchedBodies);
  }

  const compact = outline.join('\n');
  const compressedTokens = estimateTokens(compact);
  const savedTokens = Math.max(0, originalTokens - compressedTokens);
  if (savedTokens < 30) {
    return { text: source, sliced: false, originalTokens, compressedTokens: originalTokens, savedTokens: 0, note: '', language };
  }

  return {
    text: compact,
    sliced: true,
    originalTokens,
    compressedTokens,
    savedTokens,
    note: `${language} outline (${syms.length} symbols, ${matchedBodies.length} matched)`,
    language,
  };
}

// ── Strategy 3: Deterministic Structural Log & Tool-Output Compression ──

const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const IMPORTANT_LOG_RE =
  /(?:^|\b)(?:error(?:\[[^\]]+\])?:|failed|failure|fatal|panic|exception|traceback|assertionerror|typeerror|referenceerror|syntaxerror|FAIL\b|✕|✗|✖|not ok \d+|--- FAIL:|Expected:|Received:|TS\d{4}:|error\[E\d{4}\]|^\s*E\s+|^\+\+\+ |^--- |^@@ )/i;
const PASSING_LOG_RE =
  /^(?:\s*(?:PASS|✓|✔|ok \d+|# pass\b|passed\b|test [A-Za-z0-9_:.<>/-]+ \.\.\. ok|--- PASS:|=== RUN\s+)|\s*[A-Za-z0-9_./-]+\.py::[A-Za-z0-9_:\[\]-]+\s+PASSED|\s*(?:Compiling|Downloading|Fetching|Updating|Fresh|Checking|added \d+ packages|npm warn)\b)/i;
const SUMMARY_LOG_RE =
  /(?:\b\d+\s+(?:passed|failed|skipped|errors?)\b|test result:\s*(?:ok|FAILED)|Tests?\s+\d+\s+(?:passed|failed)|^(?:FAIL|ok)\s+\S+\s+[0-9.]+s|Command failed|exit code \d+)/i;
const SPINNER_ONLY_RE = /^[\s⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\\-─=█▓▒░#.]+$/;

/** Several sentence breaks ("... end. Next") mark a paragraph of writing rather than a log line. */
function looksLikeProseLine(line: string): boolean {
  return (line.match(/[.!?…]["'”)]?\s+\S/g)?.length ?? 0) >= 3;
}

export function looksLikeLogText(text: string): boolean {
  if (text.length < 900) return false;
  const lines = text.split(/\r?\n/);
  if (lines.length < 18) {
    // A few very long lines is a log blob, unless they are paragraphs of prose (an article pasted to summarize).
    return lines.some((ln) => ln.length > 600 && !looksLikeProseLine(ln));
  }
  // Mostly sentences (a design doc that mentions "failed" now and then) is writing, not a log to cut.
  const sample = lines.slice(0, 120).map((ln) => ln.trim()).filter(Boolean);
  const sentences = sample.filter(
    (ln) => ln.split(/\s+/).length >= 8 && /[.!?…]["'”)]?$/.test(ln) && !ln.includes('\x1b[')
  ).length;
  if (sample.length > 0 && sentences / sample.length >= 0.5) return false;
  let signals = 0;
  for (const ln of lines.slice(0, 120)) {
    if (
      PASSING_LOG_RE.test(ln) ||
      IMPORTANT_LOG_RE.test(ln) ||
      SUMMARY_LOG_RE.test(ln) ||
      ln.includes('\x1b[') ||
      /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(ln)
    ) {
      signals += 1;
    }
  }
  return signals >= 4;
}

export function compressLogOutput(
  rawText: string,
  opts?: { maxLines?: number; maxChars?: number; minChars?: number; label?: string }
): LogCompressionOutput {
  if (!rawText) {
    return {
      text: '',
      compressed: false,
      originalTokens: 0,
      compressedTokens: 0,
      savedTokens: 0,
      note: '',
      foldedPassing: 0,
      collapsedRepeats: 0,
      omittedLines: 0,
    };
  }

  const maxLines = opts?.maxLines ?? 80;
  const maxChars = opts?.maxChars ?? 5500;
  const minChars = opts?.minChars ?? 800;
  const label = opts?.label ?? 'log';
  const originalTokens = estimateTokens(rawText);

  if (rawText.length < minChars && !rawText.includes('\x1b[')) {
    return {
      text: rawText,
      compressed: false,
      originalTokens,
      compressedTokens: originalTokens,
      savedTokens: 0,
      note: '',
      foldedPassing: 0,
      collapsedRepeats: 0,
      omittedLines: 0,
    };
  }

  const strippedLines = rawText
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_CSI_RE, '')
    .split('\n')
    .map((ln) => {
      if (ln.includes('\r')) {
        const parts = ln.split('\r').filter((p) => p.trim().length > 0);
        return (parts[parts.length - 1] ?? '').trimEnd();
      }
      return ln.trimEnd();
    })
    .filter((ln) => !(SPINNER_ONLY_RE.test(ln) && ln.trim().length <= 60));

  const cleanedJoined = strippedLines.join('\n');
  if (strippedLines.length <= 6 && cleanedJoined.length > maxChars) {
    const head = cleanedJoined.slice(0, Math.floor(maxChars / 2));
    const tail = cleanedJoined.slice(-Math.floor(maxChars / 3));
    const omitted = cleanedJoined.length - head.length - tail.length;
    const compact = `${head}\n... [omitted ${omitted.toLocaleString()} chars of ${label} — toggle Raw for full] ...\n${tail}`;
    const compressedTokens = estimateTokens(compact);
    const savedTokens = Math.max(0, originalTokens - compressedTokens);
    return {
      text: compact,
      compressed: savedTokens > 0,
      originalTokens,
      compressedTokens,
      savedTokens,
      note: `trimmed oversized blob (${omitted.toLocaleString()} chars omitted)`,
      foldedPassing: 0,
      collapsedRepeats: 0,
      omittedLines: 0,
    };
  }

  // Collapse consecutive repeated lines (normalizing timings/sizes)
  const deduped: string[] = [];
  let collapsedRepeats = 0;
  const normKey = (s: string) => s.trim().replace(/\b\d+(?:\.\d+)?(?:(?:ms|s|MB|KB)\b|%)/g, '<N>');
  for (let i = 0; i < strippedLines.length; ) {
    const cur = strippedLines[i];
    const key = normKey(cur);
    let run = 1;
    while (i + run < strippedLines.length && cur.trim() && normKey(strippedLines[i + run]) === key) {
      run += 1;
    }
    if (run >= 3) {
      deduped.push(`${cur}  [×${run}]`);
      collapsedRepeats += run - 1;
    } else {
      for (let k = 0; k < run; k += 1) deduped.push(strippedLines[i + k]);
    }
    i += run;
  }

  // Mark important lines (errors, diffs, summaries) + surrounding context
  const important = new Set<number>();
  for (let i = 0; i < deduped.length; i += 1) {
    if (IMPORTANT_LOG_RE.test(deduped[i]) || SUMMARY_LOG_RE.test(deduped[i])) {
      for (let k = Math.max(0, i - 2); k < Math.min(deduped.length, i + 5); k += 1) {
        important.add(k);
      }
    }
  }

  // Fold runs of passing test / build chatter
  const filtered: string[] = [];
  let foldedPassing = 0;
  let passRunStart = -1;
  let passRunCount = 0;

  const flushPassRun = () => {
    if (passRunCount >= 4) {
      filtered.push(`... [${passRunCount} passing/chatter lines folded] ...`);
      foldedPassing += passRunCount;
    } else if (passRunCount > 0 && passRunStart >= 0) {
      for (let k = 0; k < passRunCount; k += 1) {
        filtered.push(deduped[passRunStart + k]);
      }
    }
    passRunStart = -1;
    passRunCount = 0;
  };

  for (let i = 0; i < deduped.length; i += 1) {
    if (!important.has(i) && PASSING_LOG_RE.test(deduped[i])) {
      if (passRunStart < 0) passRunStart = i;
      passRunCount += 1;
      continue;
    }
    if (passRunCount > 0) flushPassRun();
    filtered.push(deduped[i]);
  }
  if (passRunCount > 0) flushPassRun();

  // Head + important windows + tail framing
  let omittedLines = 0;
  let finalLines = filtered;
  if (filtered.length > maxLines) {
    const keep = new Set<number>();
    const headN = Math.min(12, Math.floor(maxLines / 5));
    const tailN = Math.min(22, Math.floor(maxLines / 3));
    for (let i = 0; i < headN; i += 1) keep.add(i);
    for (let i = Math.max(0, filtered.length - tailN); i < filtered.length; i += 1) keep.add(i);
    for (let i = 0; i < filtered.length; i += 1) {
      if (IMPORTANT_LOG_RE.test(filtered[i]) || SUMMARY_LOG_RE.test(filtered[i])) {
        for (let k = Math.max(0, i - 2); k < Math.min(filtered.length, i + 5); k += 1) {
          keep.add(k);
        }
      }
    }

    const ordered = Array.from(keep).sort((a, b) => a - b);
    const bounded =
      ordered.length > maxLines
        ? new Set([...ordered.slice(0, headN), ...ordered.slice(-(maxLines - headN))])
        : keep;

    const framed: string[] = [];
    let gap = 0;
    for (let i = 0; i < filtered.length; i += 1) {
      if (bounded.has(i)) {
        if (gap > 0) {
          framed.push(`... [omitted ${gap} lines — toggle Raw for full ${label}] ...`);
          omittedLines += gap;
          gap = 0;
        }
        framed.push(filtered[i]);
      } else {
        gap += 1;
      }
    }
    if (gap > 0) {
      framed.push(`... [omitted ${gap} lines — toggle Raw for full ${label}] ...`);
      omittedLines += gap;
    }
    finalLines = framed;
  }

  let compact = finalLines.join('\n').trim();
  if (compact.length > maxChars) {
    const head = compact.slice(0, Math.floor(maxChars / 2)).trimEnd();
    const tail = compact.slice(-Math.floor(maxChars / 2 - 120)).trimStart();
    const omitted = Math.max(0, compact.length - head.length - tail.length);
    compact = `${head}\n... [omitted ${omitted.toLocaleString()} chars] ...\n${tail}`;
  }

  const compressedTokens = estimateTokens(compact);
  const savedTokens = Math.max(0, originalTokens - compressedTokens);
  if (savedTokens <= 12) {
    return {
      text: rawText,
      compressed: false,
      originalTokens,
      compressedTokens: originalTokens,
      savedTokens: 0,
      note: '',
      foldedPassing: 0,
      collapsedRepeats: 0,
      omittedLines: 0,
    };
  }

  const notes: string[] = [];
  if (foldedPassing > 0) notes.push(`${foldedPassing} passing lines folded`);
  if (collapsedRepeats > 0) notes.push(`${collapsedRepeats} repeats collapsed`);
  if (omittedLines > 0) notes.push(`${omittedLines} middle lines omitted`);
  if (notes.length === 0) notes.push('ANSI & noise trimmed');

  return {
    text: compact,
    compressed: true,
    originalTokens,
    compressedTokens,
    savedTokens,
    note: notes.join(', '),
    foldedPassing,
    collapsedRepeats,
    omittedLines,
  };
}

// ── Strategy 1: Cache-Stable Chat Prompt Builder & Turn/Attachment Deduplicator ──

/** Invariant Zone-A system instruction — byte-identical across turns, modes, and attachments. */
export const INVARIANT_CHAT_SYSTEM_INSTRUCTION =
  'You are RAT, a deterministic local-first AI engineering assistant. ' +
  'Answer directly, clearly, and accurately in crisp English unless the user explicitly writes in another language. ' +
  'Use clean Markdown and fenced language-tagged code blocks when sharing code or commands. ' +
  'Never fabricate file contents, command results, or verification verdicts. ' +
  'If asked to run repo commands or isolated agent tasks, mention that the user can invoke /rat commands or toggle race directly. No emojis.';

const MODE_DIRECTIVES: Record<string, string> = {
  plan: '[MODE: PLAN] Produce a crisp, ordered implementation plan and verify assumptions before writing code.',
  architect: '[MODE: ARCHITECT] Focus on clean module boundaries, contracts, invariants, and trade-offs.',
  ask: '[MODE: ASK] Explain concisely and directly without proposing unsolicited rewrites.',
  build: '[MODE: BUILD] Give direct, actionable implementation guidance and concrete code.',
};

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export function optimizeChatTurnForCacheAndDiet(opts: {
  messages: Array<{ role: 'user' | 'model'; content: string }>;
  attachments?: Array<{ name?: string; mimeType?: string; data?: string; textExcerpt?: string }>;
  projectName: string;
  mode: string;
  docSummary: string;
  bypassDiet?: boolean;
}): ChatTurnDietResult {
  const bypassed = Boolean(opts.bypassDiet);
  const modeKey = (opts.mode || 'build').trim().toLowerCase();
  const modeDirective = MODE_DIRECTIVES[modeKey] ?? MODE_DIRECTIVES.build;
  const nowIso = new Date().toISOString();

  const events: TokenDietEvent[] = [];
  let dedupSavedTokens = 0;
  let sliceSavedTokens = 0;
  let logSavedTokens = 0;
  let baselineInputTokens = 0;

  // Track SHA fingerprints across turns in this conversation window
  const seenTurnHashes = new Map<string, number>();

  const makeEvent = (
    strategy: DietStrategyId,
    label: string,
    originalTokens: number,
    compressedTokens: number,
    savedTokens: number,
    language?: string,
    previewNote?: string
  ) => {
    if (savedTokens <= 0) return;
    events.push({
      id: `wd-${fingerprintText(`${nowIso}:${label}:${savedTokens}:${events.length}`)}`,
      timestamp: nowIso,
      strategy,
      label: label.slice(0, 96),
      original_tokens: originalTokens,
      compressed_tokens: compressedTokens,
      saved_tokens: savedTokens,
      language,
      preview_note: previewNote?.slice(0, 140),
    });
  };

  // Pre-scan earlier user turns for attached context blocks (`File: name\n...`)
  const FILE_BLOCK_RE = /File:\s*([^\n]+)\n([\s\S]*?)(?=\n\n---\n\nFile:|\n\n\[Attached|$)/g;

  const contents = opts.messages.map((msg, idx) => {
    const isLastUser = idx === opts.messages.length - 1 && msg.role === 'user';
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    let msgText = msg.content;
    const origMsgTokens = estimateTokens(msgText);
    baselineInputTokens += origMsgTokens;

    if (!bypassed && msg.role === 'user') {
      // 1a. Deduplicate identical repeated user turns in history
      if (!isLastUser && msgText.length > 260) {
        const fp = fingerprintText(msgText);
        const prevIdx = seenTurnHashes.get(fp);
        if (prevIdx !== undefined) {
          const firstLine = msgText.split('\n')[0].slice(0, 110);
          const compact = `${firstLine} [same as turn #${prevIdx + 1} · ref:${fp}]`;
          const saved = Math.max(0, origMsgTokens - estimateTokens(compact));
          if (saved > 15) {
            dedupSavedTokens += saved;
            makeEvent('cache_dedup', `turn #${idx + 1} duplicate`, origMsgTokens, estimateTokens(compact), saved, undefined, `matched turn #${prevIdx + 1}`);
            msgText = compact;
          }
        } else {
          seenTurnHashes.set(fp, idx);
        }
      }

      // 1b. Compress or deduplicate inline `[Attached context]` file blocks
      if (msgText.includes('[Attached context]') && msgText.includes('File:')) {
        // Pick symbol bodies by what the user asked, not by the file text (which names every symbol).
        const questionText = msgText.slice(0, msgText.indexOf('[Attached context]'));
        msgText = msgText.replace(FILE_BLOCK_RE, (fullMatch, rawName: string, rawBody: string) => {
          const fname = rawName.trim();
          const body = rawBody.trim();
          const blockOrigToks = estimateTokens(fullMatch);
          const fp = fingerprintText(`${fname}:${body}`);
          // The turn that carried this exact name + content, not just the last file with this name.
          const prevTurn = seenTurnHashes.get(`att:${fp}`);

          if (prevTurn !== undefined && blockOrigToks >= 45) {
            const ref = `File: ${fname}\n[unchanged since turn #${prevTurn + 1} · ref:${fp} · ~${blockOrigToks} tok omitted]`;
            const saved = Math.max(0, blockOrigToks - estimateTokens(ref));
            if (saved > 15) {
              dedupSavedTokens += saved;
              makeEvent('cache_dedup', fname, blockOrigToks, estimateTokens(ref), saved, detectCodeLanguage(fname), `deduped vs turn #${prevTurn + 1}`);
              return ref;
            }
          }

          seenTurnHashes.set(`att:${fp}`, idx);

          // Multi-lang code slicing for large attached code files
          const lang = detectCodeLanguage(fname);
          if (lang === 'typescript' || lang === 'javascript' || lang === 'rust' || lang === 'go' || lang === 'python') {
            const sliced = sliceCodeToOutline(body, fname, questionText);
            if (sliced.sliced && sliced.savedTokens > 0) {
              sliceSavedTokens += sliced.savedTokens;
              makeEvent('code_slice', fname, sliced.originalTokens, sliced.compressedTokens, sliced.savedTokens, lang, sliced.note);
              return `File: ${fname} (${sliced.note})\n${sliced.text}`;
            }
          } else if (lang === 'log' || looksLikeLogText(body)) {
            const comp = compressLogOutput(body, { label: fname });
            if (comp.compressed && comp.savedTokens > 0) {
              logSavedTokens += comp.savedTokens;
              makeEvent('log_compress', fname, comp.originalTokens, comp.compressedTokens, comp.savedTokens, 'log', comp.note);
              return `File: ${fname} (${comp.note})\n${comp.text}`;
            }
          }
          return fullMatch;
        });
      } else if (looksLikeLogText(msgText)) {
        // Compress pasted terminal/test logs directly in user message
        const comp = compressLogOutput(msgText, { label: isLastUser ? 'pasted log' : `turn #${idx + 1} log` });
        if (comp.compressed && comp.savedTokens > 0) {
          logSavedTokens += comp.savedTokens;
          makeEvent('log_compress', isLastUser ? 'pasted log' : `turn #${idx + 1} log`, comp.originalTokens, comp.compressedTokens, comp.savedTokens, 'log', comp.note);
          msgText = comp.text;
        }
      }
    }

    // Process explicit structured attachments on the latest user turn
    if (isLastUser && Array.isArray(opts.attachments) && opts.attachments.length > 0) {
      for (const att of opts.attachments.slice(0, 6)) {
        if (
          att.mimeType &&
          ALLOWED_IMAGE_MIMES.has(att.mimeType) &&
          typeof att.data === 'string' &&
          att.data.length > 0 &&
          att.data.length < 8_000_000
        ) {
          parts.push({ inlineData: { mimeType: att.mimeType, data: att.data } });
        } else if (typeof att.textExcerpt === 'string' && att.textExcerpt.trim()) {
          const fname = att.name || 'document';
          let excerpt = att.textExcerpt.slice(0, 24000);
          const origAttToks = estimateTokens(excerpt);
          baselineInputTokens += origAttToks;

          if (!bypassed) {
            const fp = fingerprintText(`${fname}:${excerpt}`);
            const prevTurn = seenTurnHashes.get(`att:${fp}`);
            if (prevTurn !== undefined && origAttToks >= 45) {
              const ref = `[unchanged since turn #${prevTurn + 1} · ref:${fp} · ~${origAttToks} tok omitted]`;
              const saved = Math.max(0, origAttToks - estimateTokens(ref));
              if (saved > 15) {
                dedupSavedTokens += saved;
                makeEvent('cache_dedup', fname, origAttToks, estimateTokens(ref), saved, detectCodeLanguage(fname), `deduped vs turn #${prevTurn + 1}`);
                excerpt = ref;
              }
            } else {
              const lang = detectCodeLanguage(fname);
              if (lang === 'typescript' || lang === 'javascript' || lang === 'rust' || lang === 'go' || lang === 'python') {
                const ctxAt = msgText.indexOf('[Attached context]');
                const sliced = sliceCodeToOutline(excerpt, fname, ctxAt >= 0 ? msgText.slice(0, ctxAt) : msgText);
                if (sliced.sliced && sliced.savedTokens > 0) {
                  sliceSavedTokens += sliced.savedTokens;
                  makeEvent('code_slice', fname, sliced.originalTokens, sliced.compressedTokens, sliced.savedTokens, lang, sliced.note);
                  excerpt = sliced.text;
                }
              } else if (lang === 'log' || looksLikeLogText(excerpt)) {
                const comp = compressLogOutput(excerpt, { label: fname });
                if (comp.compressed && comp.savedTokens > 0) {
                  logSavedTokens += comp.savedTokens;
                  makeEvent('log_compress', fname, comp.originalTokens, comp.compressedTokens, comp.savedTokens, 'log', comp.note);
                  excerpt = comp.text;
                }
              }
            }
          }

          parts.push({ text: `[Attached file: ${fname}]\n${excerpt.slice(0, 6000)}` });
        }
      }
    }

    // Zone C (Volatile Tail): place project/mode/doc context on the last user turn so Zone A systemInstruction stays 100% cache-stable
    if (isLastUser) {
      const ctxLines = [`[Workspace: ${opts.projectName}]`, modeDirective];
      if (opts.docSummary && opts.docSummary !== 'none') {
        ctxLines.push(`[Indexed project docs: ${opts.docSummary}]`);
      }
      parts.push({ text: `${ctxLines.join(' · ')}\n\n${msgText}` });
    } else {
      parts.push({ text: msgText });
    }

    return { role: msg.role, parts };
  });

  const totalSavedTokens = dedupSavedTokens + sliceSavedTokens + logSavedTokens;
  return {
    systemInstruction: INVARIANT_CHAT_SYSTEM_INSTRUCTION,
    contents,
    bypassed,
    totalSavedTokens,
    dedupSavedTokens,
    sliceSavedTokens,
    logSavedTokens,
    baselineInputTokens,
    events,
  };
}

// ── Unified UI Summary & Merging Math ──

export function createEmptyDietLedger(): TokenDietLedger {
  return {
    lean_saved_tokens: 0,
    cache_read_tokens: 0,
    dedup_saved_tokens: 0,
    slice_saved_tokens: 0,
    radar_saved_tokens: 0,
    log_compress_saved_tokens: 0,
    local_intercept_saved_tokens: 0,
    handoff_saved_tokens: 0,
    baseline_input_tokens: 0,
    total_saved_tokens: 0,
    diet_paused: false,
    recent_events: [],
  };
}

export function mergeDietLedgers(
  primary: Partial<TokenDietLedger> | null | undefined,
  secondary: Partial<TokenDietLedger> | null | undefined
): TokenDietLedger {
  const a = primary ?? {};
  const b = secondary ?? {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

  const lean = num(a.lean_saved_tokens) + num(b.lean_saved_tokens);
  const cache = num(a.cache_read_tokens) + num(b.cache_read_tokens);
  const dedup = num(a.dedup_saved_tokens) + num(b.dedup_saved_tokens);
  const slice = num(a.slice_saved_tokens) + num(b.slice_saved_tokens);
  const radar = num(a.radar_saved_tokens) + num(b.radar_saved_tokens);
  const logc = num(a.log_compress_saved_tokens) + num(b.log_compress_saved_tokens);
  const localInt = num(a.local_intercept_saved_tokens) + num(b.local_intercept_saved_tokens);
  const handoff = num(a.handoff_saved_tokens) + num(b.handoff_saved_tokens);
  const baseline = num(a.baseline_input_tokens) + num(b.baseline_input_tokens);
  const total = lean + cache + dedup + slice + radar + logc + localInt + handoff;

  const byId = new Map<string, TokenDietEvent>();
  for (const list of [a.recent_events, b.recent_events]) {
    if (!Array.isArray(list)) continue;
    for (const ev of list) {
      if (ev && typeof ev.id === 'string' && ev.saved_tokens > 0) {
        byId.set(ev.id, ev);
      }
    }
  }
  const mergedEvents = Array.from(byId.values())
    .sort((x, y) => (y.timestamp || '').localeCompare(x.timestamp || ''))
    .slice(0, 20);

  return {
    lean_saved_tokens: lean,
    cache_read_tokens: cache,
    dedup_saved_tokens: dedup,
    slice_saved_tokens: slice,
    radar_saved_tokens: radar,
    log_compress_saved_tokens: logc,
    local_intercept_saved_tokens: localInt,
    handoff_saved_tokens: handoff,
    baseline_input_tokens: baseline,
    total_saved_tokens: total,
    diet_paused: Boolean(a.diet_paused ?? b.diet_paused ?? false),
    recent_events: mergedEvents,
  };
}

export function computeDietSummary(
  ledger: Partial<TokenDietLedger> | null | undefined,
  usedTokensForPct?: number
): DietSummaryView {
  const d = ledger ?? {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

  const cacheDedup = num(d.cache_read_tokens) + num(d.dedup_saved_tokens);
  const codeSlice = num(d.slice_saved_tokens) + num(d.radar_saved_tokens);
  const logCompress = num(d.log_compress_saved_tokens);
  const compaction = num(d.lean_saved_tokens) + num(d.local_intercept_saved_tokens) + num(d.handoff_saved_tokens);
  const totalSavedTokens = cacheDedup + codeSlice + logCompress + compaction;

  const pctDenominator =
    num(d.baseline_input_tokens) > 0
      ? Math.max(totalSavedTokens, num(d.baseline_input_tokens))
      : typeof usedTokensForPct === 'number' && usedTokensForPct > 0
        ? usedTokensForPct + totalSavedTokens
        : 0;

  const savingsPct =
    totalSavedTokens > 0 && pctDenominator > 0
      ? Math.min(99, Math.max(1, Math.round((totalSavedTokens / pctDenominator) * 100)))
      : null;

  const share = (val: number) => (totalSavedTokens > 0 ? Math.round((val / totalSavedTokens) * 100) : 0);

  const groups: DietBreakdownGroup[] = [
    { id: 'cache_dedup', label: 'Cache & Dedup', shortLabel: 'cache', tokens: cacheDedup, sharePct: share(cacheDedup) },
    { id: 'code_slice', label: 'Code Slicing', shortLabel: 'slice', tokens: codeSlice, sharePct: share(codeSlice) },
    { id: 'log_compress', label: 'Log Compression', shortLabel: 'logs', tokens: logCompress, sharePct: share(logCompress) },
    { id: 'compaction', label: 'Session Compaction', shortLabel: 'trim', tokens: compaction, sharePct: share(compaction) },
  ];

  return {
    totalSavedTokens,
    savingsPct,
    groups,
    recentEvents: Array.isArray(d.recent_events) ? d.recent_events.slice(0, 8) : [],
    dietPaused: Boolean(d.diet_paused),
  };
}
