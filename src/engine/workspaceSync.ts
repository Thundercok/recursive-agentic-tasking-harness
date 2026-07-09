import type { SmartNote } from '../types';
import type { ExternalToolId } from '../tools/registry';
import {
  createDefaultSnapshot,
  type WorkspaceConversation,
  type WorkspaceProject,
  type WorkspaceSnapshot,
} from './workspaceStore';

export type WorkspaceSyncState = 'synced' | 'saving' | 'fallback';

export interface PersistedWorkspaceBundle {
  version: 1;
  updatedAt: string;
  projects: WorkspaceProject[];
  activeProjectId: string;
  conversations: WorkspaceConversation[];
  activeConversationId: string;
  notes: SmartNote[];
  enabledToolIds: ExternalToolId[];
}

const VALID_TOOL_IDS = new Set<ExternalToolId>(['documents', 'notes', 'translate']);

/**
 * Strip transient streaming flags and large base64 previews before persistence/export.
 * Keeps every thread and message: this bundle is the server copy and the export, so a cap here deletes history
 * on the next save. (The localStorage cache in workspaceStore.ts keeps its own, smaller cap.)
 */
export function compactWorkspaceForStorage(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    ...snapshot,
    conversations: snapshot.conversations.map((c) => ({
      ...c,
      messages: c.messages.map((m) => ({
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
}

export function buildWorkspaceBundle(
  snapshot: WorkspaceSnapshot,
  notes: SmartNote[],
  enabledToolIds: ExternalToolId[],
  updatedAt = new Date().toISOString()
): PersistedWorkspaceBundle {
  const compact = compactWorkspaceForStorage(snapshot);
  return {
    version: 1,
    updatedAt,
    projects: compact.projects,
    activeProjectId: compact.activeProjectId,
    conversations: compact.conversations,
    activeConversationId: compact.activeConversationId,
    notes,
    enabledToolIds: enabledToolIds.filter((id) => VALID_TOOL_IDS.has(id)),
  };
}

export function normalizeWorkspaceBundle(raw: unknown): PersistedWorkspaceBundle | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.projects) || obj.projects.length === 0) return null;
  if (!Array.isArray(obj.conversations) || obj.conversations.length === 0) return null;

  const projects = obj.projects.filter(
    (p): p is WorkspaceProject =>
      Boolean(p && typeof p === 'object' && typeof (p as WorkspaceProject).id === 'string')
  );
  const conversations = obj.conversations.filter(
    (c): c is WorkspaceConversation =>
      Boolean(
        c &&
          typeof c === 'object' &&
          typeof (c as WorkspaceConversation).id === 'string' &&
          Array.isArray((c as WorkspaceConversation).messages)
      )
  );
  if (projects.length === 0 || conversations.length === 0) return null;

  const activeProjectId =
    typeof obj.activeProjectId === 'string' && projects.some((p) => p.id === obj.activeProjectId)
      ? obj.activeProjectId
      : projects[0].id;

  const activeConversationId =
    typeof obj.activeConversationId === 'string' &&
    conversations.some((c) => c.id === obj.activeConversationId)
      ? obj.activeConversationId
      : conversations.find((c) => c.projectId === activeProjectId && !c.archived)?.id ??
        conversations[0].id;

  const notes = Array.isArray(obj.notes)
    ? obj.notes.filter(
        (n): n is SmartNote =>
          Boolean(n && typeof n === 'object' && typeof (n as SmartNote).id === 'string')
      )
    : [];

  const rawTools = Array.isArray(obj.enabledToolIds) ? obj.enabledToolIds : null;
  const enabledToolIds: ExternalToolId[] = rawTools
    ? rawTools.filter((id): id is ExternalToolId => VALID_TOOL_IDS.has(id as ExternalToolId))
    : ['documents', 'notes', 'translate'];

  return {
    version: 1,
    updatedAt:
      typeof obj.updatedAt === 'string' && obj.updatedAt.trim()
        ? obj.updatedAt
        : new Date().toISOString(),
    projects,
    activeProjectId,
    conversations,
    activeConversationId,
    notes,
    enabledToolIds,
  };
}

export function hasSubstantiveBrowserData(bundle: PersistedWorkspaceBundle): boolean {
  const hasMessages = bundle.conversations.some((c) => c.messages.length > 0);
  const hasExtraThreads = bundle.conversations.length > 1;
  const hasExtraProjects = bundle.projects.length > 1;
  const hasNotes = bundle.notes.length > 0;
  return hasMessages || hasExtraThreads || hasExtraProjects || hasNotes;
}

/**
 * Reconcile local browser state against the server-backed `.rat_workspace.json` file.
 * - If server exists and is valid, hydrate from server.
 * - If server does not exist yet and browser already has threads/notes, migrate browser -> server.
 * - Otherwise keep default/browser state cleanly.
 */
export function reconcileWorkspaceBundles(
  browserBundle: PersistedWorkspaceBundle,
  serverRaw: unknown | null
): {
  resolved: PersistedWorkspaceBundle;
  source: 'server' | 'migrate-browser' | 'browser';
} {
  const serverBundle = normalizeWorkspaceBundle(serverRaw);
  if (serverBundle) {
    return { resolved: serverBundle, source: 'server' };
  }
  if (hasSubstantiveBrowserData(browserBundle)) {
    return { resolved: browserBundle, source: 'migrate-browser' };
  }
  return { resolved: browserBundle, source: 'browser' };
}

export function serializeWorkspaceForExport(bundle: PersistedWorkspaceBundle): string {
  return JSON.stringify(bundle, null, 2);
}

export function parseImportedWorkspace(
  jsonText: string
): { ok: true; bundle: PersistedWorkspaceBundle } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(jsonText);
    const normalized = normalizeWorkspaceBundle(parsed);
    if (!normalized) {
      return {
        ok: false,
        error: 'Invalid RAT Desk backup file. Expected projects and conversations arrays.',
      };
    }
    return { ok: true, bundle: normalized };
  } catch {
    return {
      ok: false,
      error: 'Could not parse JSON backup file.',
    };
  }
}

export function extractSnapshotFromBundle(bundle: PersistedWorkspaceBundle): WorkspaceSnapshot {
  const base = createDefaultSnapshot();
  return {
    projects: bundle.projects.length > 0 ? bundle.projects : base.projects,
    conversations: bundle.conversations.length > 0 ? bundle.conversations : base.conversations,
    activeProjectId: bundle.activeProjectId || base.activeProjectId,
    activeConversationId: bundle.activeConversationId || base.activeConversationId,
  };
}
