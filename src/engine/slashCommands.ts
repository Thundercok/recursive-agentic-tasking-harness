import type { SmartNote, ViewSpec, WorkspaceDocument } from '../types';
import { hybridSearchPages } from './hybridSearch';

export interface RatCliViewBlock {
  type?: string;
  data?: Record<string, unknown>;
}

export interface RatCliEnvelope {
  schema: 'rat.cli/1';
  command: string | null;
  argv?: string[];
  ok: boolean;
  exit_code: number;
  data?: Record<string, unknown>;
  view?: {
    schema_version?: number;
    artifact_id?: string;
    revision?: number;
    title?: string;
    subtitle?: string;
    blocks?: RatCliViewBlock[];
  };
  latency_ms?: number;
  transport?: string;
}

export interface SlashWorkspaceContext {
  projectCount?: number;
  threadCount?: number;
  activeRoute?: string;
  storageMode?: 'synced' | 'saving' | 'fallback';
  /** Why the server could not run the Python CLI (missing module, no Python), when it said. */
  bridgeReason?: string;
}

interface RatExecResponse {
  bridgeAvailable?: boolean;
  reason?: string;
  envelope?: RatCliEnvelope;
  schema?: string;
  exit_code?: number;
  data?: Record<string, unknown>;
  view?: RatCliEnvelope['view'];
  command?: string | null;
  argv?: string[];
  ok?: boolean;
  latency_ms?: number;
  transport?: string;
}

// The Python CLI has no search/dedup/tools/help subcommands, so these always run in the browser.
const BROWSER_ONLY_COMMANDS = new Set(['search', 'dedup', 'tools', 'help']);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseSlashCommandArgv(rawCommand: string): string[] {
  const cleaned = rawCommand
    .trim()
    .replace(/^\/(?:rat|p)\b\s*/i, '')
    .replace(/^\//, '')
    .trim();
  if (!cleaned) return ['help'];

  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const token = match[1] ?? match[2] ?? match[3];
    if (token !== undefined && token.length > 0) {
      tokens.push(token);
    }
  }
  return tokens.length > 0 ? tokens : ['help'];
}

const MAX_OUTPUT_LINES = 120;

/** CLI output as table rows: keeps indentation, drops blank lines, and says how many lines were cut. */
function outputLinesToRows(text: string): string[][] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const rows = lines.slice(0, MAX_OUTPUT_LINES).map((line, i) => [String(i + 1), line]);
  if (lines.length > MAX_OUTPUT_LINES) {
    rows.push(['…', `${lines.length - MAX_OUTPUT_LINES} more lines not shown (run the command in a terminal for the full output)`]);
  }
  return rows;
}

function normalizeExitCode(code: unknown, ok: boolean): 0 | 1 | 2 | 3 {
  const n = Number(code);
  if (n === 0 || n === 1 || n === 2 || n === 3) return n;
  return ok ? 0 : 1;
}

function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function parseRatCliEnvelope(
  envelope: RatCliEnvelope,
  rawCommand: string
): ViewSpec {
  const exitCode = normalizeExitCode(envelope.exit_code, Boolean(envelope.ok));
  const blocks = Array.isArray(envelope.view?.blocks) ? envelope.view!.blocks : [];
  const data = envelope.data && typeof envelope.data === 'object' ? envelope.data : {};

  let title =
    (typeof envelope.view?.title === 'string' && envelope.view.title.trim()) ||
    (envelope.command ? `RAT ${envelope.command}` : rawCommand.trim());
  let summary =
    (typeof envelope.view?.subtitle === 'string' && envelope.view.subtitle.trim()) || '';

  let columns: string[] = ['Field', 'Value'];
  let rows: string[][] = [];
  let refusalNote: string | undefined;

  for (const block of blocks) {
    const bData = block?.data && typeof block.data === 'object' ? block.data : {};
    const bType = (block?.type || '').toLowerCase();

    if (bType === 'table' && Array.isArray(bData.columns) && Array.isArray(bData.rows)) {
      columns = bData.columns.map((c) => stringifyCell(c));
      rows = (bData.rows as unknown[]).map((r) =>
        Array.isArray(r) ? r.map((cell) => stringifyCell(cell)) : [stringifyCell(r)]
      );
      continue;
    }

    if (bType === 'summary') {
      const text = typeof bData.text === 'string' ? bData.text.trim() : '';
      const bTitle = typeof bData.title === 'string' ? bData.title.trim() : '';
      if (text && !summary) summary = text;
      if (exitCode === 3 && text && !refusalNote) refusalNote = text;
      if (bTitle && text && rows.length === 0) {
        rows.push([bTitle, text]);
      }
      continue;
    }

    if (bType === 'details') {
      const bTitle = typeof bData.title === 'string' ? bData.title.trim() : 'Details';
      const content = typeof bData.content === 'string' ? bData.content.trim() : '';
      if (content) {
        const lineRows = outputLinesToRows(content);
        if (lineRows.length > 1) {
          columns = ['Line', 'CLI Output'];
          rows = lineRows;
        } else {
          rows.push([bTitle, content]);
        }
      }
      continue;
    }

    if ((bType === 'kv' || bType === 'metrics') && Array.isArray(bData.items)) {
      for (const item of bData.items as Array<Record<string, unknown>>) {
        const k = stringifyCell(item.label ?? item.key ?? item.name);
        const v = stringifyCell(item.value ?? item.text);
        rows.push([k, v]);
      }
      continue;
    }

    if (bType === 'list' && Array.isArray(bData.items)) {
      for (const item of bData.items as unknown[]) {
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          rows.push([
            stringifyCell(obj.title ?? obj.label ?? obj.id ?? 'Item'),
            stringifyCell(obj.subtitle ?? obj.detail ?? obj.text ?? obj.value ?? ''),
          ]);
        } else {
          rows.push(['•', stringifyCell(item)]);
        }
      }
    }
  }

  if (rows.length === 0) {
    const entries = Object.entries(data);
    if (entries.length > 0) {
      if (typeof data.stdout === 'string' && data.stdout.trim()) {
        columns = ['Line', 'CLI Output'];
        rows = outputLinesToRows(data.stdout);
      } else {
        columns = ['Field', 'Value'];
        rows = entries.slice(0, 20).map(([k, v]) => [k, stringifyCell(v)]);
      }
    } else {
      rows = [['Status', exitCode === 0 ? 'Completed (exit 0)' : `Exited with code ${exitCode}`]];
    }
  }

  if (exitCode === 3) {
    const rawReason =
      refusalNote ||
      (typeof data.reason === 'string' && data.reason.trim()) ||
      (typeof data.error === 'string' && data.error.trim()) ||
      'Command refused by RAT CLI safety guard (exit 3).';
    refusalNote = rawReason;
    if (!summary) summary = rawReason;
    if (title === rawCommand.trim()) title = 'Command refused (exit 3)';
  } else if (!summary) {
    if (exitCode === 0) {
      summary = 'Executed directly via the local RAT Python CLI (rat.cli/1).';
    } else if (exitCode === 2) {
      summary =
        (typeof data.error === 'string' && data.error.trim()) ||
        'Invalid command arguments (exit 2).';
    } else {
      summary =
        (typeof data.error === 'string' && data.error.trim()) ||
        'RAT Python CLI reported an execution error (exit 1).';
    }
  }

  return {
    command: rawCommand.trim(),
    title,
    summary,
    columns,
    rows,
    source: 'python-cli',
    exitCode,
    refusalNote,
    latencyMs: typeof envelope.latency_ms === 'number' ? envelope.latency_ms : undefined,
    actions: [
      { label: 'Workspace status', command: '/rat status' },
      { label: 'List commands', command: '/rat tools' },
    ],
  };
}

export function executeSlashCommand(
  rawCommand: string,
  documents: WorkspaceDocument[],
  notes: SmartNote[],
  workspaceContext?: SlashWorkspaceContext
): ViewSpec {
  const cleaned = rawCommand.trim().replace(/^\/(?:rat|p)\b\s*/i, '').trim();
  const [sub = 'help', ...rest] = cleaned.split(/\s+/);
  const arg = rest.join(' ').trim();
  const cmd = sub.toLowerCase();

  if (cmd === 'status') {
    const totalPages = documents.reduce((sum, d) => sum + d.pages.length, 0);
    const totalChars = documents.reduce(
      (sum, d) => sum + d.pages.reduce((pSum, p) => pSum + p.text.length, 0),
      0
    );
    const hasDocs = documents.length > 0;
    const summaryParts = [
      `${documents.length} indexed ${documents.length === 1 ? 'document' : 'documents'} (${totalPages} ${totalPages === 1 ? 'page' : 'pages'} · ${Math.round(totalChars / 1000)}k chars)`,
      `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`,
    ];
    if (typeof workspaceContext?.threadCount === 'number') {
      summaryParts.push(
        `${workspaceContext.threadCount} ${workspaceContext.threadCount === 1 ? 'thread' : 'threads'}`
      );
    }

    const storageLabel =
      workspaceContext?.storageMode === 'synced'
        ? 'Local workspace file (.rat_workspace.json)'
        : workspaceContext?.storageMode === 'saving'
          ? 'Syncing to local workspace file'
          : 'Browser local storage fallback';

    return {
      command: '/rat status',
      title: 'RAT Desk Status',
      summary: summaryParts.join(' · ') + '.',
      columns: hasDocs ? ['Document', 'Type', 'Pages', 'Size', 'Category'] : ['Metric', 'Value'],
      rows: hasDocs
        ? documents.map((d) => [
            d.name,
            d.kind.toUpperCase(),
            String(d.pages.length),
            formatBytes(d.sizeBytes),
            d.category,
          ])
        : [
            ['Projects', String(workspaceContext?.projectCount ?? 1)],
            ['Threads', String(workspaceContext?.threadCount ?? 1)],
            ['Saved Notes', String(notes.length)],
            ['Indexed Documents', '0 (open /docs to index PDFs or Markdown)'],
            ['Active Route', workspaceContext?.activeRoute || 'auto'],
            ['Storage', storageLabel],
          ],
      actions: [
        { label: 'Check duplicates', command: '/rat dedup' },
        { label: 'List commands', command: '/rat tools' },
      ],
      source: 'browser-fallback',
      exitCode: 0,
    };
  }

  if (cmd === 'search') {
    const query = arg;
    if (!query) {
      return {
        command: '/rat search',
        title: 'Hybrid Document Search',
        summary: 'Provide a search query after /rat search (for example: /rat search architecture).',
        columns: ['Usage', 'Example'],
        rows: [
          ['/rat search <query>', '/rat search worktree'],
          ['/docs <query>', 'Open the Documents & PDF tool filtered to your query'],
        ],
        actions: [{ label: 'Workspace status', command: '/rat status' }],
        source: 'browser-fallback',
        exitCode: 2,
      };
    }

    if (documents.length === 0) {
      return {
        command: `/rat search ${query}`,
        title: `Hybrid Search: "${query}"`,
        summary: 'No documents are indexed yet. Open /docs to add PDFs or Markdown files, then search again.',
        columns: ['Next step', 'Command'],
        rows: [['Index documents', '/docs']],
        actions: [{ label: 'Workspace status', command: '/rat status' }],
        source: 'browser-fallback',
        exitCode: 0,
      };
    }

    const hits = hybridSearchPages(documents, query, { limit: 6 });
    return {
      command: `/rat search ${query}`,
      title: `Hybrid Search: "${query}"`,
      summary:
        hits.length > 0
          ? `Found ${hits.length} matching ${hits.length === 1 ? 'page' : 'pages'} using BM25 + 3-gram cosine (RRF k=60).`
          : `No pages matched "${query}" across ${documents.length} indexed ${documents.length === 1 ? 'document' : 'documents'}.`,
      columns: ['Document', 'Page', 'Score', 'Excerpt'],
      rows: hits.map((h) => [
        h.docName,
        `p.${h.pageNumber}`,
        h.score.toFixed(2),
        h.snippet.slice(0, 96) + (h.snippet.length > 96 ? '…' : ''),
      ]),
      actions: [{ label: 'Workspace status', command: '/rat status' }],
      source: 'browser-fallback',
      exitCode: 0,
    };
  }

  if (cmd === 'dedup') {
    const seen = new Map<string, WorkspaceDocument[]>();
    for (const doc of documents) {
      const key = doc.name.toLowerCase().replace(/\s*\(\d+\)|(?:^|[\s_-])v\d+\b/g, '').trim();
      const bucket = seen.get(key) ?? [];
      bucket.push(doc);
      seen.set(key, bucket);
    }
    const dupes = Array.from(seen.entries()).filter(([, list]) => list.length > 1);
    return {
      command: '/rat dedup',
      title: 'Duplicate Document Check',
      summary:
        dupes.length === 0
          ? `No duplicate documents detected across ${documents.length} indexed ${documents.length === 1 ? 'file' : 'files'}.`
          : `Detected ${dupes.length} duplicate ${dupes.length === 1 ? 'group' : 'groups'} with matching filenames or versions.`,
      columns: ['Group', 'Copies', 'Files'],
      rows:
        dupes.length > 0
          ? dupes.map(([key, list]) => [key, String(list.length), list.map((d) => d.name).join(', ')])
          : [['Library', '0 duplicates', 'All indexed documents are unique']],
      actions: [{ label: 'Workspace status', command: '/rat status' }],
      source: 'browser-fallback',
      exitCode: 0,
    };
  }

  if (cmd === 'tools') {
    return {
      command: '/rat tools',
      title: 'RAT Desk Command & Tool Directory',
      summary: 'Run these commands directly from the composer without leaving your thread.',
      columns: ['Command', 'Action', 'Example'],
      rows: [
        ['/build · /plan · /architect · /ask', 'Switch active session mode or run one turn in that mode', '/plan refactor auth'],
        ['/race <prompt>', 'Run selected lanes in parallel isolated git worktrees', '/race fix parser edge case'],
        ['/trim · /handoff', 'Trim tool sludge or compress context at zero cloud quota', '/trim'],
        ['/vitals · /history · /evolve', 'Open Health & Quotas, Run History, or Evolve drawer', '/vitals'],
        ['/docs · /notes · /translate', 'Open modular external tools (PDF index, Notes, En↔Vi)', '/note check diff'],
        ['/rat status · /rat search · /rat dedup', 'Inspect workspace index, hybrid search, or duplicate files', '/rat status'],
      ],
      actions: [
        { label: 'Workspace status', command: '/rat status' },
        { label: 'Open vitals', command: '/vitals' },
      ],
      source: 'browser-fallback',
      exitCode: 0,
    };
  }

  const unknown = cleaned !== '' && cmd !== 'help';
  return {
    command: unknown ? `/rat ${cmd}` : '/rat help',
    title: unknown ? `Could not run /rat ${cmd}` : 'RAT Command Guide',
    summary: unknown
      ? workspaceContext?.bridgeReason
        ? `"/rat ${cmd}" did not run: ${workspaceContext.bridgeReason}`
        : `"/rat ${cmd}" did not run: the local RAT CLI bridge is not reachable, and the browser only knows status, search, dedup, tools and help.`
      : 'Ask a direct engineering question, switch modes, race lanes, or invoke local commands.',
    columns: ['Command', 'Description'],
    rows: [
      ['/build · /plan · /architect · /ask', 'Switch session mode (Shift+Tab cycles modes in the composer)'],
      ['/race <prompt>', 'Race 2–4 agents in isolated git worktrees and score verified diffs'],
      ['/vitals · /trim · /handoff', 'Inspect session context health, drop tool sludge, or run zero-quota handoff'],
      ['/history · /evolve', 'Review verified runlog entries, raw diffs, and local improvement suggestions'],
      ['/docs · /notes · /translate', 'Open modular external tools for PDF search, Markdown notes, or translation'],
      ['/rat status · /rat search <query>', 'Inspect workspace state or run hybrid BM25 + cosine document search'],
      ['/rat dedup · /rat tools', 'Check for duplicate documents or view the full command directory'],
    ],
    actions: [
      { label: 'Workspace status', command: '/rat status' },
      { label: 'List commands', command: '/rat tools' },
    ],
    source: 'browser-fallback',
    exitCode: unknown ? 2 : 0,
  };
}

/**
 * Executes a `/rat <cmd>` slash command via POST /api/rat/exec (rat.cli/1 envelope),
 * preserving exit codes 0, 1, 2, and 3 (refused). Gracefully falls back to the
 * in-browser handler if the server or Python CLI is unreachable or does not expose
 * browser-local commands (`dedup`, `tools`, `help`).
 */
export async function executeSlashCommandWithBridge(
  rawCommand: string,
  documents: WorkspaceDocument[],
  notes: SmartNote[],
  fetchImpl: typeof fetch = globalThis.fetch,
  workspaceContext?: SlashWorkspaceContext
): Promise<ViewSpec> {
  const argv = parseSlashCommandArgv(rawCommand);
  const subcommand = (argv[0] ?? 'help').toLowerCase();

  if (BROWSER_ONLY_COMMANDS.has(subcommand)) {
    return executeSlashCommand(rawCommand, documents, notes, workspaceContext);
  }

  try {
    const resp = await fetchImpl('/api/rat/exec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ argv }),
    });

    const contentType = resp.headers?.get?.('content-type') ?? '';
    if (!contentType.includes('application/json') && !resp.ok) {
      return executeSlashCommand(rawCommand, documents, notes, workspaceContext);
    }

    const payload = (await resp.json()) as RatExecResponse;

    if (payload.bridgeAvailable === true && payload.envelope?.schema === 'rat.cli/1') {
      return parseRatCliEnvelope(payload.envelope, rawCommand);
    }

    if (payload.bridgeAvailable === false) {
      // The server says why (no Python, a module missing and "uv sync" to fix it); dropping that left only "not reachable".
      const bridgeReason = typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : undefined;
      return executeSlashCommand(rawCommand, documents, notes, { ...workspaceContext, bridgeReason });
    }

    if (payload.schema === 'rat.cli/1') {
      const errText =
        payload.data && typeof payload.data.error === 'string' ? payload.data.error : '';
      if (BROWSER_ONLY_COMMANDS.has(subcommand) && /not in the RAT CLI allowlist/i.test(errText)) {
        return executeSlashCommand(rawCommand, documents, notes, workspaceContext);
      }
      return parseRatCliEnvelope(payload as RatCliEnvelope, rawCommand);
    }

    return executeSlashCommand(rawCommand, documents, notes, workspaceContext);
  } catch {
    return executeSlashCommand(rawCommand, documents, notes, workspaceContext);
  }
}
