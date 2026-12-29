import type { CitationSource, SearchHit, ViewSpec } from '../types';
import type { RatCoreRunResponse } from './ratCoreBridge';
import { normalizeWorkGraphOverlay, type WorkGraphOverlay } from './workGraph';

export type WorkspaceSection = 'workspace' | 'agent' | 'knowledge' | 'diagnostics';
export type KnowledgeSubTab = 'documents' | 'notes' | 'translate';
export type QuietDrawerKind = 'none' | 'notebooks' | 'knowledge' | 'vitals' | 'inspector';

export interface MessageUndoState {
  status: 'idle' | 'checking' | 'confirm' | 'reverted' | 'conflict';
  message?: string;
}

export interface MessageAttachment {
  id: string;
  name: string;
  kind: 'image' | 'document';
  mimeType: string;
  sizeBytes: number;
  previewDataUrl?: string;
  base64Data?: string;
  textExcerpt?: string;
  pageCount?: number;
}

export interface ExecutionStep {
  id: string;
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'missed';
}

export interface ExecutedCommandRecord {
  command: string;
  exitCode?: number;
  latencyMs?: number;
  transport?: string;
}

export interface ExecutionTrace {
  agent: string;
  routeKind: string;
  routeReason?: string;
  escalated: boolean;
  escalationNote?: string;
  stage: 'routing' | 'executing' | 'verifying' | 'completed' | 'failed';
  processStatus: 'ok' | 'error' | 'refused' | 'running' | 'n/a';
  exitCode?: number;
  verification: {
    status: 'verified' | 'signed' | 'low' | 'rejected' | 'unverified';
    label: string;
    unsupportedClaims?: string[];
  };
  commands?: ExecutedCommandRecord[];
  diff?: string;
  stdout?: string;
  stderr?: string;
  taskId?: string;
  tokens?: number | null;
  seconds?: number | null;
  steps: ExecutionStep[];
}

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  streaming?: boolean;
  /** While streaming: what the agent did so far. */
  steps?: string[];
  error?: string;
  reviewStatus?: 'signed';
  signedAt?: string;
  signedBy?: string;
  attachments?: MessageAttachment[];
  citations?: CitationSource[];
  searchHits?: SearchHit[];
  commandSpec?: ViewSpec;
  execution?: ExecutionTrace;
  coreRun?: RatCoreRunResponse;
  undoState?: MessageUndoState;
}

export interface WorkspaceConversation {
  id: string;
  projectId: string;
  title: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  messages: ConversationMessage[];
}

export interface WorkspaceProject {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceSnapshot {
  projects: WorkspaceProject[];
  conversations: WorkspaceConversation[];
  activeProjectId: string;
  activeConversationId: string;
  workGraphOverlay?: WorkGraphOverlay;
  /**
   * The pre-7844d2b chat relation overlay, kept verbatim. It has no work graph equivalent (chats, fold-backs,
   * suggestions), and dropping the key erased the user's edits on the first save after the upgrade.
   */
  legacyChatRelationOverlay?: unknown;
}

export const WORKSPACE_STORAGE_KEY = 'rat_workspace_state_v2';
export const DEFAULT_PROJECT_ID = 'proj-local-workspace';

export function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** First `max` characters, counted by code point so an emoji is never cut in half. */
export function clipChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

export function deriveConversationTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/\s+/g, ' ')
    .replace(/^(agent:|@[\w-]+(?![\w/.-])|\/(build|plan|architect|ask|race|raw|p|docs|notes|note|translate)(?![\w/.-])|translate:|search:|note:)\s*/i, '')
    .trim();
  if (!cleaned) return 'Untitled thread';
  // Count code points so an emoji is never cut in half.
  const chars = Array.from(cleaned);
  return chars.length > 52 ? `${chars.slice(0, 52).join('').trim()}…` : cleaned;
}

export function createDefaultSnapshot(nowIso = new Date().toISOString()): WorkspaceSnapshot {
  const project: WorkspaceProject = {
    id: DEFAULT_PROJECT_ID,
    name: 'Local Workspace',
    description: 'Default local repository and research environment',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const conv: WorkspaceConversation = {
    id: makeId('conv'),
    projectId: project.id,
    title: 'New session',
    archived: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    messages: [],
  };
  return {
    projects: [project],
    conversations: [conv],
    activeProjectId: project.id,
    activeConversationId: conv.id,
  };
}

export function createProject(
  snapshot: WorkspaceSnapshot,
  name: string,
  description = ''
): WorkspaceSnapshot {
  const trimmed = name.trim();
  if (!trimmed) return snapshot;
  const now = new Date().toISOString();
  const project: WorkspaceProject = {
    id: makeId('proj'),
    name: clipChars(trimmed, 64),
    description: clipChars(description.trim(), 160),
    createdAt: now,
    updatedAt: now,
  };
  const conv: WorkspaceConversation = {
    id: makeId('conv'),
    projectId: project.id,
    title: 'New session',
    archived: false,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  return {
    ...snapshot,
    projects: [project, ...snapshot.projects],
    conversations: [conv, ...snapshot.conversations],
    activeProjectId: project.id,
    activeConversationId: conv.id,
  };
}

export function renameProject(
  snapshot: WorkspaceSnapshot,
  projectId: string,
  nextName: string
): WorkspaceSnapshot {
  const cleaned = clipChars(nextName.trim(), 64).trim();
  if (!cleaned) return snapshot;
  const existing = snapshot.projects.find((p) => p.id === projectId);
  if (!existing || existing.name === cleaned) return snapshot;
  const now = new Date().toISOString();
  return {
    ...snapshot,
    projects: snapshot.projects.map((p) =>
      p.id === projectId ? { ...p, name: cleaned, updatedAt: now } : p
    ),
  };
}

export function switchProject(snapshot: WorkspaceSnapshot, projectId: string): WorkspaceSnapshot {
  if (!snapshot.projects.some((p) => p.id === projectId)) return snapshot;
  const existing = snapshot.conversations.find((c) => c.projectId === projectId && !c.archived);
  if (existing) {
    return {
      ...snapshot,
      activeProjectId: projectId,
      activeConversationId: existing.id,
    };
  }
  const now = new Date().toISOString();
  const fresh: WorkspaceConversation = {
    id: makeId('conv'),
    projectId,
    title: 'New session',
    archived: false,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  return {
    ...snapshot,
    conversations: [fresh, ...snapshot.conversations],
    activeProjectId: projectId,
    activeConversationId: fresh.id,
  };
}

export function createConversation(
  snapshot: WorkspaceSnapshot,
  projectId = snapshot.activeProjectId
): WorkspaceSnapshot {
  const now = new Date().toISOString();
  const conv: WorkspaceConversation = {
    id: makeId('conv'),
    projectId,
    title: 'New session',
    archived: false,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  return {
    ...snapshot,
    conversations: [conv, ...snapshot.conversations],
    activeProjectId: projectId,
    activeConversationId: conv.id,
  };
}

export function renameConversation(
  snapshot: WorkspaceSnapshot,
  conversationId: string,
  nextTitle: string
): WorkspaceSnapshot {
  const cleaned = clipChars(nextTitle.trim(), 80).trim();
  if (!cleaned) return snapshot;
  const now = new Date().toISOString();
  return {
    ...snapshot,
    conversations: snapshot.conversations.map((c) =>
      c.id === conversationId ? { ...c, title: cleaned, updatedAt: now } : c
    ),
  };
}

export function setConversationArchived(
  snapshot: WorkspaceSnapshot,
  conversationId: string,
  archived: boolean
): WorkspaceSnapshot {
  const now = new Date().toISOString();
  const updated = snapshot.conversations.map((c) =>
    c.id === conversationId ? { ...c, archived, updatedAt: now } : c
  );

  let nextActiveId = snapshot.activeConversationId;
  if (archived && snapshot.activeConversationId === conversationId) {
    const fallback = updated.find(
      (c) => c.projectId === snapshot.activeProjectId && !c.archived
    );
    if (fallback) {
      nextActiveId = fallback.id;
    } else {
      const fresh: WorkspaceConversation = {
        id: makeId('conv'),
        projectId: snapshot.activeProjectId,
        title: 'New session',
        archived: false,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
      return {
        ...snapshot,
        conversations: [fresh, ...updated],
        activeConversationId: fresh.id,
      };
    }
  }

  return {
    ...snapshot,
    conversations: updated,
    activeConversationId: nextActiveId,
  };
}

export function deleteConversation(
  snapshot: WorkspaceSnapshot,
  conversationId: string
): WorkspaceSnapshot {
  const remaining = snapshot.conversations.filter((c) => c.id !== conversationId);
  if (snapshot.activeConversationId !== conversationId) {
    return { ...snapshot, conversations: remaining };
  }
  const fallback = remaining.find(
    (c) => c.projectId === snapshot.activeProjectId && !c.archived
  );
  if (fallback) {
    return {
      ...snapshot,
      conversations: remaining,
      activeConversationId: fallback.id,
    };
  }
  const now = new Date().toISOString();
  const fresh: WorkspaceConversation = {
    id: makeId('conv'),
    projectId: snapshot.activeProjectId,
    title: 'New session',
    archived: false,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  return {
    ...snapshot,
    conversations: [fresh, ...remaining],
    activeConversationId: fresh.id,
  };
}

export function toggleMessageSigned(
  snapshot: WorkspaceSnapshot,
  conversationId: string,
  messageId: string,
  signer?: string
): WorkspaceSnapshot {
  const now = new Date().toISOString();
  let changed = false;

  const conversations = snapshot.conversations.map((conv) => {
    if (conv.id !== conversationId) return conv;
    const nextMessages = conv.messages.map((msg) => {
      if (msg.id !== messageId || msg.role !== 'assistant' || msg.streaming) return msg;
      changed = true;
      if (msg.reviewStatus === 'signed') {
        return {
          ...msg,
          reviewStatus: undefined,
          signedAt: undefined,
          signedBy: undefined,
        };
      }
      return {
        ...msg,
        reviewStatus: 'signed' as const,
        signedAt: now,
        signedBy: signer?.trim() || msg.execution?.agent || 'RAT',
      };
    });
    return changed ? { ...conv, updatedAt: now, messages: nextMessages } : conv;
  });

  return changed ? { ...snapshot, conversations } : snapshot;
}

const INTERRUPTED_NOTE = 'Reply interrupted: the page was reloaded or closed before it finished.';

/**
 * A reply that was still running when the workspace was saved (reload, closed tab) would otherwise load as an
 * empty, finished-looking card. Run this only on load: a live session has real running replies.
 */
export function repairInterruptedReplies(conversations: WorkspaceConversation[]): WorkspaceConversation[] {
  return conversations.map((c) => {
    if (!Array.isArray(c.messages)) return c;
    let changed = false;
    const messages = c.messages.map((m) => {
      const exec = m.execution;
      const running =
        m.role === 'assistant' &&
        (m.streaming === true ||
          (exec != null && (exec.processStatus === 'running' || ['routing', 'executing', 'verifying'].includes(exec.stage))));
      if (!running) return m;
      changed = true;
      return {
        ...m,
        streaming: false,
        content: m.content || INTERRUPTED_NOTE,
        error: m.error ?? INTERRUPTED_NOTE,
        execution: exec
          ? {
              ...exec,
              stage: 'failed' as const,
              processStatus: 'error' as const,
              verification: { status: 'unverified' as const, label: 'interrupted' },
              steps: exec.steps.map((st) => (st.status === 'running' ? { ...st, status: 'missed' as const } : st)),
            }
          : exec,
      };
    });
    return changed ? { ...c, messages } : c;
  });
}

export function loadWorkspaceSnapshot(): WorkspaceSnapshot {
  try {
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return createDefaultSnapshot();
    const parsed = JSON.parse(raw) as Partial<WorkspaceSnapshot>;
    if (!Array.isArray(parsed.projects) || parsed.projects.length === 0) {
      return createDefaultSnapshot();
    }
    if (!Array.isArray(parsed.conversations) || parsed.conversations.length === 0) {
      return createDefaultSnapshot();
    }
    const activeProjectId = parsed.projects.some((p) => p.id === parsed.activeProjectId)
      ? (parsed.activeProjectId as string)
      : parsed.projects[0].id;
    const activeConversationId = parsed.conversations.some(
      (c) => c.id === parsed.activeConversationId
    )
      ? (parsed.activeConversationId as string)
      : parsed.conversations.find((c) => c.projectId === activeProjectId && !c.archived)?.id ??
        parsed.conversations[0].id;

    const workGraphOverlay =
      normalizeWorkGraphOverlay(parsed.workGraphOverlay) ?? undefined;
    const legacy = parsed as { chatRelationOverlay?: unknown; legacyChatRelationOverlay?: unknown };
    const legacyChatRelationOverlay = legacy.legacyChatRelationOverlay ?? legacy.chatRelationOverlay;
    return {
      projects: parsed.projects,
      conversations: repairInterruptedReplies(parsed.conversations),
      activeProjectId,
      activeConversationId,
      ...(workGraphOverlay ? { workGraphOverlay } : {}),
      ...(legacyChatRelationOverlay && typeof legacyChatRelationOverlay === 'object'
        ? { legacyChatRelationOverlay }
        : {}),
    };
  } catch {
    return createDefaultSnapshot();
  }
}

/**
 * The `max` threads used most recently (and always the open one), in their list order. Taking the first `max`
 * of the list dropped an older thread the user was working in, so its offline edits were lost on reload.
 */
function recentConversations(snapshot: WorkspaceSnapshot, max: number): WorkspaceConversation[] {
  if (snapshot.conversations.length <= max) return snapshot.conversations;
  const time = (c: WorkspaceConversation) => {
    const t = Date.parse(c.updatedAt);
    return Number.isFinite(t) ? t : 0;
  };
  const keep = new Set(
    [...snapshot.conversations]
      .sort((a, b) => Number(b.id === snapshot.activeConversationId) - Number(a.id === snapshot.activeConversationId) || time(b) - time(a))
      .slice(0, max)
      .map((c) => c.id)
  );
  return snapshot.conversations.filter((c) => keep.has(c.id));
}

export function saveWorkspaceSnapshot(snapshot: WorkspaceSnapshot): boolean {
  try {
    // Strip heavy base64 image blobs before persisting to localStorage to stay well below quota
    const compact: WorkspaceSnapshot = {
      ...snapshot,
      conversations: recentConversations(snapshot, 40).map((c) => ({
        ...c,
        messages: c.messages.slice(-40).map((m) => ({
          ...m,
          streaming: false,
          attachments: m.attachments?.map((att) => ({
            ...att,
            base64Data: undefined,
            previewDataUrl: undefined,
          })),
        })),
      })),
    };
    localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(compact));
    return true;
  } catch {
    return false;
  }
}
