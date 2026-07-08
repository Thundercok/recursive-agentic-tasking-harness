import type { ConversationMessage, MessageAttachment } from './workspaceStore';
import type { WorkspaceDocument } from '../types';
import type { SessionVitalsItem } from './agentPCoreBridge';

export type ContextHealthLevel = 'fresh' | 'healthy' | 'warming' | 'heavy';

export interface ContextHealthSnapshot {
  estimatedTokens: number;
  windowLimitTokens: number;
  usagePct: number;
  remainingPct: number;
  messageCount: number;
  turnCount: number;
  activeWindowMessages: number;
  historyWindowMax: number;
  historyDepthPct: number;
  trimmedMessages: number;
  docCount: number;
  pendingAttachmentCount: number;
  level: ContextHealthLevel;
  label: string;
  compactTokens: string;
  compactLimit: string;
  hostSession: SessionVitalsItem | null;
}

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 32_000;
export const ACTIVE_HISTORY_MESSAGE_WINDOW = 10;
const IMAGE_TOKEN_ESTIMATE = 280;

export function estimateTextTokens(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return Math.max(1, Math.ceil(cleaned.length / 4));
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function computeWorkspaceContextHealth(input: {
  messages: ConversationMessage[];
  attachments?: MessageAttachment[];
  documents?: WorkspaceDocument[];
  hostSession?: SessionVitalsItem | null;
  windowLimitTokens?: number;
}): ContextHealthSnapshot {
  const messages = input.messages ?? [];
  const attachments = input.attachments ?? [];
  const documents = input.documents ?? [];
  const hostSession = input.hostSession ?? null;
  const windowLimitTokens = Math.max(
    1_000,
    input.windowLimitTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS
  );

  let estimatedTokens = 0;
  let turnCount = 0;

  for (const msg of messages) {
    if (msg.role === 'user') turnCount += 1;
    estimatedTokens += estimateTextTokens(msg.content);
    if (msg.attachments) {
      for (const att of msg.attachments) {
        if (att.kind === 'image') {
          estimatedTokens += IMAGE_TOKEN_ESTIMATE;
        } else if (att.textExcerpt) {
          estimatedTokens += estimateTextTokens(att.textExcerpt);
        }
      }
    }
    if (msg.commandSpec) {
      estimatedTokens += estimateTextTokens(msg.commandSpec.summary || '');
      for (const row of msg.commandSpec.rows) {
        estimatedTokens += estimateTextTokens(row.join(' '));
      }
    }
  }

  for (const att of attachments) {
    if (att.kind === 'image') {
      estimatedTokens += IMAGE_TOKEN_ESTIMATE;
    } else if (att.textExcerpt) {
      estimatedTokens += estimateTextTokens(att.textExcerpt);
    }
  }

  const messageCount = messages.length;
  const activeWindowMessages = Math.min(messageCount, ACTIVE_HISTORY_MESSAGE_WINDOW);
  const trimmedMessages = Math.max(0, messageCount - ACTIVE_HISTORY_MESSAGE_WINDOW);
  const usagePct = Math.min(100, Math.round((estimatedTokens / windowLimitTokens) * 100));
  const remainingPct = Math.max(0, 100 - usagePct);
  const historyDepthPct = Math.min(
    100,
    Math.round((messageCount / ACTIVE_HISTORY_MESSAGE_WINDOW) * 100)
  );

  let level: ContextHealthLevel = 'healthy';
  if (messageCount === 0 && attachments.length === 0) {
    level = 'fresh';
  } else if (usagePct >= 75 || trimmedMessages >= 6) {
    level = 'heavy';
  } else if (usagePct >= 45 || trimmedMessages > 0 || messageCount >= 8) {
    level = 'warming';
  }

  return {
    estimatedTokens,
    windowLimitTokens,
    usagePct,
    remainingPct,
    messageCount,
    turnCount,
    activeWindowMessages,
    historyWindowMax: ACTIVE_HISTORY_MESSAGE_WINDOW,
    historyDepthPct,
    trimmedMessages,
    docCount: documents.length,
    pendingAttachmentCount: attachments.length,
    level,
    label: level,
    compactTokens: formatTokenCount(estimatedTokens),
    compactLimit: formatTokenCount(windowLimitTokens),
    hostSession,
  };
}
