import type { WorkspaceDocument } from '../types';
import type {
  ConversationMessage,
  ExecutionTrace,
  MessageAttachment,
} from '../engine/workspaceStore';
import type {
  RatCoreAgentName,
  RatCoreLaneSelection,
  RatCoreRunResponse,
} from '../engine/ratCoreBridge';
import {
  DEFAULT_EXTERNAL_TOOLS,
  matchExternalToolSlashCommand,
  type ExternalToolId,
} from '../tools/registry';

export type RatCoreSessionMode = 'build' | 'plan' | 'architect' | 'ask';
export const RAT_CORE_MODES: readonly RatCoreSessionMode[] = ['build', 'plan', 'architect', 'ask'];

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function readIndexedDocuments(): WorkspaceDocument[] {
  try {
    const raw = window.localStorage.getItem('rat_desk_custom_docs_v1');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as WorkspaceDocument[]) : [];
  } catch {
    return [];
  }
}

export function computeRouteHint(
  input: string,
  sessionMode: RatCoreSessionMode,
  raceMode: boolean,
  raceLaneCount: number,
  enabledToolIds: ExternalToolId[]
): string | null {
  const trimmed = input.trim();
  if (!trimmed) return raceMode ? `rat · parallel race (${raceLaneCount} lanes)` : null;
  if (/^\/(build|plan|architect|ask)\b/i.test(trimmed)) {
    const m = trimmed.slice(1).split(/\s+/)[0].toLowerCase();
    return `rat · mode ${m}`;
  }
  if (/^\/raw\b/i.test(trimmed)) return 'raw turn · diet bypassed';
  if (/^\/trim\b/i.test(trimmed)) return 'rat · /trim (0 quota)';
  if (/^\/handoff\b/i.test(trimmed)) return 'rat · /handoff (0 quota)';
  if (/^\/vitals\b/i.test(trimmed)) return 'drawer · health & quotas';
  if (/^\/history\b/i.test(trimmed)) return 'drawer · run history';
  if (/^\/race\b/i.test(trimmed) || raceMode) {
    return `rat · parallel race (${raceLaneCount} lanes)`;
  }
  if (/^\/(?:rat|p)\b/i.test(trimmed)) return 'local CLI bridge';

  const toolMatch = matchExternalToolSlashCommand(
    trimmed,
    DEFAULT_EXTERNAL_TOOLS,
    enabledToolIds
  );
  if (toolMatch) {
    const tool = DEFAULT_EXTERNAL_TOOLS.find((t) => t.id === toolMatch.toolId);
    return `external tool · ${tool?.shortLabel ?? toolMatch.toolId}`;
  }

  return `rat · ${sessionMode}`;
}

export function buildCoreRunExecutionTrace(opts: {
  runRes: RatCoreRunResponse;
  shouldRunRace: boolean;
  raceLanes: RatCoreAgentName[];
  pinnedLane: RatCoreLaneSelection;
  sessionMode: RatCoreSessionMode;
}): { answer: string; trace: ExecutionTrace } {
  const { runRes, shouldRunRace, raceLanes, pinnedLane, sessionMode } = opts;
  const winner = runRes.winner;
  const answer =
    winner?.response ||
    runRes.case_report?.answer ||
    runRes.reason ||
    'No output returned from rat.';

  const verdictStatus =
    (winner?.verdict as 'verified' | 'low' | 'rejected' | 'unverified') ??
    (runRes.ok ? 'low' : 'unverified');

  const trace: ExecutionTrace = {
    stage: runRes.ok ? 'completed' : 'failed',
    routeKind: 'agent',
    agent: winner?.agent || pinnedLane,
    routeReason: shouldRunRace
      ? `Parallel worktree race (${raceLanes.join(' vs ')})`
      : `rat · ${sessionMode} mode`,
    escalated: false,
    processStatus: runRes.ok ? 'ok' : 'error',
    exitCode: winner?.exit_code ?? (runRes.ok ? 0 : 1),
    tokens: winner?.tokens ?? runRes.case_report?.cost?.tokens,
    seconds: winner?.seconds ?? runRes.case_report?.cost?.seconds,
    taskId: winner?.task_id,
    diff: winner?.diff,
    verification: {
      status: verdictStatus,
      label: verdictStatus,
      unsupportedClaims: winner?.unsupported_claims,
    },
    steps: [
      {
        id: 'core-run',
        label: shouldRunRace ? 'Multi-agent worktree race' : `Execute in ${sessionMode} mode`,
        status: runRes.ok ? 'done' : 'missed',
      },
    ],
  };

  return { answer, trace };
}

/** Placeholder older versions stored for a reply with no text; it is not something the model said. */
export const NO_OUTPUT_TEXT = '(no output)';

/** A stream that ended with no text and no error is a failed reply, not a finished one reading "(no output)". */
export function emptyReplyError(accumulated: string, existingError: string | undefined): string | null {
  if (accumulated.trim() || existingError) return null;
  return 'The model sent back an empty reply. Send again, or pick another model.';
}

export function buildChatStreamPayload(opts: {
  previousMessages: ConversationMessage[];
  rawInput: string;
  attachments: MessageAttachment[];
}): {
  messages: Array<{ role: string; content: string }>;
  images: Array<{ mimeType: string; data: string | undefined }>;
} {
  const { previousMessages, rawInput, attachments } = opts;
  const docAttachmentContext = attachments
    .filter((a) => a.kind === 'document' && a.textExcerpt)
    .map((a) => `File: ${a.name}\n${a.textExcerpt}`)
    .join('\n\n---\n\n');

  // A failed or empty reply is not something the assistant said: replaying it makes the model repeat the error.
  const usable = previousMessages.filter(
    (m) => !m.error && m.content.trim().length > 0 && !(m.role === 'assistant' && m.content === NO_OUTPUT_TEXT)
  );
  const messages = [
    ...usable.slice(-10).map((m) => ({
      role: m.role,
      content: m.content,
    })),
    {
      role: 'user',
      content: docAttachmentContext
        ? `${rawInput}\n\n[Attached context]\n${docAttachmentContext}`
        : rawInput,
    },
  ];

  const images = attachments
    .filter((a) => a.kind === 'image' && a.base64Data)
    .map((a) => ({ mimeType: a.mimeType, data: a.base64Data }));

  return { messages, images };
}

export interface ChatStreamResult {
  accumulated: string;
  finalModel: string;
  finalTokens: number | null;
  streamError: string | null;
}

export async function consumeChatSseStream(
  body: ReadableStream<Uint8Array>,
  initialModel: string,
  callbacks: {
    onDelta: (accumulated: string) => void;
    onDiet?: (payload: Record<string, unknown>) => void;
    onError: (errMsg: string, accumulated: string) => void;
  }
): Promise<ChatStreamResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let finalModel = initialModel;
  let finalTokens: number | null = null;
  let streamError: string | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      if (!frame.trim()) continue;
      let eventName = '';
      const dataLines: string[] = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length === 0) continue;
      try {
        const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
        const kind =
          typeof payload.type === 'string' && payload.type
            ? payload.type
            : eventName || 'message';

        if (typeof payload.model === 'string' && payload.model) {
          finalModel = payload.model;
        }

        if (kind === 'delta') {
          const chunk =
            typeof payload.text === 'string'
              ? payload.text
              : typeof payload.delta === 'string'
                ? payload.delta
                : '';
          if (chunk) {
            accumulated += chunk;
            callbacks.onDelta(accumulated);
          }
        } else if (kind === 'diet') {
          callbacks.onDiet?.(payload);
        } else if (kind === 'done') {
          if (typeof payload.tokens === 'number' && Number.isFinite(payload.tokens)) {
            finalTokens = payload.tokens;
          }
        } else if (kind === 'error') {
          const errMsg =
            typeof payload.message === 'string'
              ? payload.message
              : typeof payload.error === 'string'
                ? payload.error
                : 'Stream error.';
          streamError = errMsg;
          callbacks.onError(errMsg, accumulated);
        }
      } catch {
        // ignore malformed SSE frame
      }
    }
  }

  return { accumulated, finalModel, finalTokens, streamError };
}

const PREFIX_ROUTES: Array<{ re: RegExp; command: string; bare: string }> = [
  { re: /^\s*(?:ghi\s*ch[uú]|note)\s*:\s*/i, command: '/note', bare: '/notes' },
  { re: /^\s*(?:d[iị]ch|translate)\s*:\s*/i, command: '/translate', bare: '/translate' },
  { re: /^\s*(?:t[iì]m|search)\s*:\s*/i, command: '/docs', bare: '/docs' },
];

/**
 * The composer labels "note: …", "ghi chú: …", "dịch: …" and "tìm: …" as Save note / Translate / Search docs,
 * so send them to those tools instead of to the agent.
 */
export function rewriteComposerPrefix(input: string): string {
  const nfc = input.normalize('NFC');
  for (const route of PREFIX_ROUTES) {
    const m = nfc.match(route.re);
    if (m) {
      const rest = nfc.slice(m[0].length).trim();
      return rest ? `${route.command} ${rest}` : route.bare;
    }
  }
  return input;
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

export type SlashCheck = { kind: 'typo'; suggestion: string } | { kind: 'disabled'; command: string } | null;

/**
 * A "/word" that is not a command would go to the agent as a prompt (and a pinned lane runs it in build mode).
 * Catch a command of a disabled tool, and a near-miss of a known command; anything else (/tmp, /usr/...) passes.
 */
export function checkSlashCommand(
  input: string,
  known: string[],
  disabled: string[],
  /** The draft held last time: sending the same text again means it was meant (a question about /node). */
  alreadyWarned?: string | null
): SlashCheck {
  if (alreadyWarned != null && input.trim() === alreadyWarned.trim()) return null;
  const m = input.trim().match(/^(\/[a-z][a-z-]*)(?=\s|$)/i);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const knownSet = new Set(known.map((k) => k.trim().toLowerCase()));
  if (knownSet.has(cmd)) return null;
  if (disabled.some((d) => d.trim().toLowerCase() === cmd)) return { kind: 'disabled', command: cmd };
  let best: string | null = null;
  let bestDist = Infinity;
  for (const k of knownSet) {
    const d = editDistance(cmd, k);
    if (d < bestDist) {
      bestDist = d;
      best = k;
    }
  }
  const limit = cmd.length <= 5 ? 1 : 2;
  return best && bestDist <= limit ? { kind: 'typo', suggestion: best } : null;
}

const NETWORK_ERROR_RE = /failed to fetch|networkerror|load failed|network request failed|err_connection/i;

/** What to show when a chat stream throws: Stop is not an error, and a dropped connection gets a plain sentence. */
export function describeStreamFailure(err: unknown): { aborted: boolean; message: string } {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'AbortError') return { aborted: true, message: 'Generation stopped.' };
  const raw = err instanceof Error ? err.message : '';
  if (!raw) return { aborted: false, message: 'Stream connection failed.' };
  if (NETWORK_ERROR_RE.test(raw)) {
    return {
      aborted: false,
      message: 'Could not reach the Web Desk server. Check that it is still running, then send again.',
    };
  }
  return { aborted: false, message: raw };
}

/** A reply the user stopped keeps its partial text but says it was stopped. */
export function markReplyStopped(m: ConversationMessage): ConversationMessage {
  return {
    ...m,
    content: m.content || 'Generation stopped.',
    streaming: false,
    execution: m.execution
      ? {
          ...m.execution,
          stage: 'completed',
          processStatus: 'n/a',
          verification: { status: 'unverified', label: 'stopped' },
          steps: m.execution.steps.map((step) =>
            step.status === 'running' ? { ...step, label: 'Stopped by you', status: 'missed' } : step
          ),
        }
      : undefined,
  };
}

export const ATTACH_TEXT_LIMIT = 48_000;

/** Files the composer's picker offers: text, code, config and the images the chat stream accepts. */
export const ATTACH_ACCEPT = [
  '.pdf', '.md', '.markdown', '.txt', '.json', '.jsonc', '.csv', '.tsv', '.log',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.java', '.kt', '.swift', '.c', '.h',
  '.cpp', '.hpp', '.cc', '.cs', '.rb', '.php', '.scala', '.dart', '.lua', '.sql', '.sh', '.bash', '.zsh',
  '.html', '.htm', '.css', '.scss', '.vue', '.svelte', '.xml', '.yaml', '.yml', '.toml', '.ini', '.env.example',
  '.diff', '.patch', '.tex', '.r',
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
].join(',');

/**
 * Text for a dropped/picked non-image file. Binary files (.docx, .zip, .xlsx read as text) are refused, and a cut
 * at the size limit is written into the excerpt so neither the user nor the model thinks it saw the whole file.
 */
export function prepareTextAttachment(
  text: string,
  name: string
): { ok: true; excerpt: string; truncated: boolean } | { ok: false; reason: string } {
  const sample = text.slice(0, 8000);
  const nul = (sample.match(/\u0000/g) ?? []).length;
  const bad = (sample.match(/�/g) ?? []).length;
  if (nul > 0 || (sample.length > 0 && bad / sample.length > 0.02)) {
    return {
      ok: false,
      reason: `${name} is not a text file. Attach text, code or images; save Office files as PDF and open them in Documents.`,
    };
  }
  if (text.length <= ATTACH_TEXT_LIMIT) return { ok: true, excerpt: text, truncated: false };
  return {
    ok: true,
    excerpt: `${text.slice(0, ATTACH_TEXT_LIMIT)}\n\n[… ${name} truncated: ${(text.length - ATTACH_TEXT_LIMIT).toLocaleString('en-US')} more characters not attached]`,
    truncated: true,
  };
}

/** Only the RAT CLI's own exit 0 counts as verified; a browser-side lookup is just information. */
export function cliVerification(spec: { exitCode?: number; source?: string }): {
  status: 'verified' | 'low' | 'unverified';
  label: string;
} {
  const exitCode = spec.exitCode ?? 0;
  if (exitCode !== 0) return { status: 'unverified', label: `exit ${exitCode}` };
  return spec.source === 'python-cli' ? { status: 'verified', label: 'exit 0' } : { status: 'low', label: 'browser lookup' };
}

const DRAFTS_KEY = 'rat_desk_composer_drafts_v1';
const MAX_DRAFTS = 50;

interface DraftStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function readDrafts(storage: DraftStorage): Record<string, string> {
  try {
    const parsed = JSON.parse(storage.getItem(DRAFTS_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The unsent composer text of a thread, so a reload or a thread switch does not lose it. */
export function loadComposerDraft(storage: DraftStorage | null | undefined, convId: string | undefined): string {
  if (!storage || !convId) return '';
  const value = readDrafts(storage)[convId];
  return typeof value === 'string' ? value : '';
}

export function saveComposerDraft(storage: DraftStorage | null | undefined, convId: string | undefined, text: string): void {
  if (!storage || !convId) return;
  try {
    const drafts = readDrafts(storage);
    delete drafts[convId];
    if (text.trim()) drafts[convId] = text;
    const keys = Object.keys(drafts);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_DRAFTS))) delete drafts[old];
    storage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    // storage full or blocked: the draft just is not kept
  }
}

/** The `[Attached context]` block a chat turn carries; a pinned-lane or race run needs the same file text. */
function attachmentContext(attachments: MessageAttachment[]): string {
  return attachments
    .filter((a) => a.kind === 'document' && a.textExcerpt)
    .map((a) => `File: ${a.name}\n${a.textExcerpt}`)
    .join('\n\n---\n\n');
}

/** Prompt for /api/rat-core/run: the typed prompt plus attached file text (it used to drop the files). */
export function buildCoreRunPrompt(prompt: string, attachments: MessageAttachment[]): string {
  const ctx = attachmentContext(attachments);
  if (!ctx) return prompt;
  return prompt ? `${prompt}\n\n[Attached context]\n${ctx}` : `[Attached context]\n${ctx}`;
}

/**
 * A turn that goes to a pinned lane or a race needs some text for the agent. Checked before the draft and the
 * staged files are cleared; null when the turn can go.
 */
export function coreRunPromptProblem(opts: {
  rawInput: string;
  attachments: MessageAttachment[];
  raceMode: boolean;
  pinnedLane: string;
}): string | null {
  const trimmed = opts.rawInput.trim();
  const isSlashRace = /^\/race\b/i.test(trimmed);
  const prompt = trimmed.replace(/^\/raw\b/i, '').replace(/^\s*\/race\b/i, '').trim();
  const hasImages = opts.attachments.some((a) => a.kind === 'image');
  const race = isSlashRace || opts.raceMode;
  const core = race || (!hasImages && opts.pinnedLane !== 'auto');
  if (!core || prompt || attachmentContext(opts.attachments)) return null;
  if (race) return 'Type a prompt for the race: race lanes get text, not images.';
  return `Type a prompt for ${opts.pinnedLane}.`;
}

/** What a failed pinned-lane or race run shows: Stop is not an error, and a dropped connection gets a sentence. */
export function describeRunFailure(err: unknown): { aborted: boolean; reason: string } {
  const { aborted, message } = describeStreamFailure(err);
  return { aborted, reason: aborted ? 'Run stopped.' : message === 'Stream connection failed.' ? 'Could not connect to rat.' : message };
}

const CHAT_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const OTHER_IMAGE_EXT = /\.(heic|heif|bmp|tiff?|avif|ico|jxl|raw|cr2|nef|dng|psd)$/i;

/**
 * A photo in a format the chat cannot take (iPhone HEIC, BMP, TIFF…) fell through to the text reader and was
 * refused as "not a text file. Attach text, code or images", which reads as nonsense for an image.
 */
export function unsupportedImageReason(file: { name: string; type: string }): string | null {
  if (CHAT_IMAGE_MIME.has(file.type) || file.type === 'image/svg+xml') return null;
  if (!file.type.startsWith('image/') && !OTHER_IMAGE_EXT.test(file.name)) return null;
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toUpperCase() : 'this';
  return `${file.name} is a ${ext} image; the chat takes PNG, JPEG, WebP or GIF. Export it in one of those and attach it again.`;
}
