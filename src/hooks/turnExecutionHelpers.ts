import type { WorkspaceDocument } from '../types';
import type {
  ConversationMessage,
  ExecutionTrace,
  MessageAttachment,
} from '../engine/workspaceStore';
import type {
  AgentPCoreAgentName,
  AgentPCoreLaneSelection,
  AgentPCoreRunResponse,
} from '../engine/agentPCoreBridge';
import type { AgentPCoreSessionMode } from './useAgentPCore';
import {
  DEFAULT_EXTERNAL_TOOLS,
  matchExternalToolSlashCommand,
  type ExternalToolId,
} from '../tools/registry';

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
  sessionMode: AgentPCoreSessionMode,
  raceMode: boolean,
  raceLaneCount: number,
  enabledToolIds: ExternalToolId[]
): string | null {
  const trimmed = input.trim();
  if (!trimmed) return raceMode ? `agent_p_core · parallel race (${raceLaneCount} lanes)` : null;
  if (/^\/(build|plan|architect|ask)\b/i.test(trimmed)) {
    const m = trimmed.slice(1).split(/\s+/)[0].toLowerCase();
    return `agent_p_core · mode ${m}`;
  }
  if (/^\/raw\b/i.test(trimmed)) return 'raw turn · diet bypassed';
  if (/^\/trim\b/i.test(trimmed)) return 'agent_p_core · /trim (0 quota)';
  if (/^\/handoff\b/i.test(trimmed)) return 'agent_p_core · /handoff (0 quota)';
  if (/^\/vitals\b/i.test(trimmed)) return 'drawer · health & quotas';
  if (/^\/evolve\b/i.test(trimmed)) return 'drawer · evolve';
  if (/^\/history\b/i.test(trimmed)) return 'drawer · run history';
  if (/^\/race\b/i.test(trimmed) || raceMode) {
    return `agent_p_core · parallel race (${raceLaneCount} lanes)`;
  }
  if (/^\/p\b/i.test(trimmed)) return 'local CLI bridge';

  const toolMatch = matchExternalToolSlashCommand(
    trimmed,
    DEFAULT_EXTERNAL_TOOLS,
    enabledToolIds
  );
  if (toolMatch) {
    const tool = DEFAULT_EXTERNAL_TOOLS.find((t) => t.id === toolMatch.toolId);
    return `external tool · ${tool?.shortLabel ?? toolMatch.toolId}`;
  }

  return `agent_p_core · ${sessionMode}`;
}

export function buildCoreRunExecutionTrace(opts: {
  runRes: AgentPCoreRunResponse;
  shouldRunRace: boolean;
  raceLanes: AgentPCoreAgentName[];
  pinnedLane: AgentPCoreLaneSelection;
  sessionMode: AgentPCoreSessionMode;
}): { answer: string; trace: ExecutionTrace } {
  const { runRes, shouldRunRace, raceLanes, pinnedLane, sessionMode } = opts;
  const winner = runRes.winner;
  const answer =
    winner?.response ||
    runRes.case_report?.answer ||
    runRes.reason ||
    'No output returned from agent_p_core.';

  const verdictStatus =
    (winner?.verdict as 'verified' | 'low' | 'rejected' | 'unverified') ??
    (runRes.ok ? 'low' : 'unverified');

  const trace: ExecutionTrace = {
    stage: runRes.ok ? 'completed' : 'failed',
    routeKind: 'agent',
    agent: winner?.agent || pinnedLane,
    routeReason: shouldRunRace
      ? `Parallel worktree race (${raceLanes.join(' vs ')})`
      : `agent_p_core · ${sessionMode} mode`,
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

  const messages = [
    ...previousMessages.slice(-10).map((m) => ({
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
