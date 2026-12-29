import type { SmartNote } from '../types';
import type { ExternalToolId } from '../tools/registry';
import {
  createDefaultSnapshot,
  repairInterruptedReplies,
  type WorkspaceConversation,
  type WorkspaceProject,
  type WorkspaceSnapshot,
} from './workspaceStore';

import {
  hasWorkGraphOverlayChanges,
  normalizeWorkGraphOverlay,
  type WorkGraphOverlay,
} from './workGraph';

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
  workGraphOverlay?: WorkGraphOverlay;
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
    ...(compact.workGraphOverlay ? { workGraphOverlay: compact.workGraphOverlay } : {}),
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
  const projectIdSet = new Set(projects.map((p) => p.id));
  const conversations = repairInterruptedReplies(
    obj.conversations
      .filter(
        (c): c is WorkspaceConversation =>
          Boolean(
            c &&
              typeof c === 'object' &&
              typeof (c as WorkspaceConversation).id === 'string' &&
              Array.isArray((c as WorkspaceConversation).messages)
          )
      )
      .map((c) => ({
        ...c,
        // A thread of a project that is not in the file was invisible in every project's list.
        projectId: projectIdSet.has(c.projectId) ? c.projectId : projects[0]?.id ?? c.projectId,
        // A null or text-less message crashed the thread view and the next send.
        messages: c.messages.filter(
          (m) =>
            Boolean(m && typeof m === 'object') &&
            typeof m.id === 'string' &&
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.content === 'string'
        ),
      }))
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

  const workGraphOverlay = normalizeWorkGraphOverlay(obj.workGraphOverlay) ?? undefined;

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
    ...(workGraphOverlay ? { workGraphOverlay } : {}),
  };
}

export function hasSubstantiveBrowserData(bundle: PersistedWorkspaceBundle): boolean {
  const hasMessages = bundle.conversations.some((c) => c.messages.length > 0);
  const hasExtraThreads = bundle.conversations.length > 1;
  const hasExtraProjects = bundle.projects.length > 1;
  const hasNotes = bundle.notes.length > 0;
  const hasGraph = hasWorkGraphOverlayChanges(bundle.workGraphOverlay);
  return hasMessages || hasExtraThreads || hasExtraProjects || hasNotes || hasGraph;
}

/**
 * Reconcile local browser state against the server-backed `.rat_workspace.json` file.
 * - If server exists and is valid, hydrate from server.
 * - If server does not exist yet and browser already has threads/notes, migrate browser -> server.
 * - Otherwise keep default/browser state cleanly.
 */
export function reconcileWorkspaceBundles(
  fromBrowser: PersistedWorkspaceBundle,
  serverRaw: unknown | null,
  /** When the user started again with empty projects (ms); 0 when they never did. */
  freshSince = 0
): {
  resolved: PersistedWorkspaceBundle;
  source: 'server' | 'merge-browser' | 'migrate-browser' | 'browser';
} {
  const browserBundle = leaveOutBefore(fromBrowser, freshSince);
  const fromServer = normalizeWorkspaceBundle(serverRaw);
  const serverBundle = fromServer && leaveOutBefore(fromServer, freshSince);
  if (serverBundle) {
    const merged = mergeOfflineEdits(serverBundle, browserBundle);
    return merged ? { resolved: merged, source: 'merge-browser' } : { resolved: serverBundle, source: 'server' };
  }
  if (hasSubstantiveBrowserData(browserBundle)) {
    return { resolved: browserBundle, source: 'migrate-browser' };
  }
  return { resolved: browserBundle, source: 'browser' };
}

const ts = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * The workspace without what was last touched before `since`. Applied to the browser's copy as well as the server's: a
 * browser that was closed during the fresh start would otherwise bring the old chats back.
 */
export function leaveOutBefore(bundle: PersistedWorkspaceBundle, since: number): PersistedWorkspaceBundle {
  if (!since) return bundle;
  const { workGraphOverlay, ...rest } = bundle;
  const kept = bundle.conversations.filter((c) => ts(c.updatedAt) >= since);
  const conversations = kept.length > 0 ? kept : createDefaultSnapshot().conversations.map((c) => ({ ...c, projectId: bundle.activeProjectId }));
  return {
    ...rest,
    conversations,
    activeConversationId: conversations.some((c) => c.id === bundle.activeConversationId)
      ? bundle.activeConversationId
      : conversations[0].id,
    notes: bundle.notes.filter((n) => ts(n.updatedAt) >= since),
    ...(workGraphOverlay && ts(workGraphOverlay.updatedAt) >= since ? { workGraphOverlay } : {}),
  };
}

/**
 * Threads and notes the browser changed after the server copy was last saved (edits made while the server was
 * down, or a save that failed). Taking the server copy alone dropped them on the next load. Returns the server
 * bundle with those items added or replaced, or null when the browser has nothing newer.
 */
export function mergeOfflineEdits(
  server: PersistedWorkspaceBundle,
  browser: PersistedWorkspaceBundle
): PersistedWorkspaceBundle | null {
  const savedAt = ts(server.updatedAt);
  if (!savedAt) return null;
  const serverConvIds = new Set(server.conversations.map((c) => c.id));
  const newerConvs = browser.conversations.filter(
    (c) => ts(c.updatedAt) > savedAt && (serverConvIds.has(c.id) || c.messages.length > 0)
  );
  const newerNotes = browser.notes.filter((n) => ts(n.updatedAt) > savedAt);
  // The overlay's own time, not the bundle's: the browser bundle is stamped "now" when it is built, so it always
  // looked newer, a stale laptop overlay replaced the phone's on every load, and an unchanged one re-saved each time.
  const browserOverlay = browser.workGraphOverlay;
  const serverOverlay = server.workGraphOverlay;
  const browserHasNewerOverlay =
    hasWorkGraphOverlayChanges(browserOverlay) &&
    JSON.stringify(browserOverlay) !== JSON.stringify(serverOverlay) &&
    (!hasWorkGraphOverlayChanges(serverOverlay) ||
      ts(browserOverlay?.updatedAt) > (ts(serverOverlay?.updatedAt) || savedAt));
  if (newerConvs.length === 0 && newerNotes.length === 0 && !browserHasNewerOverlay) return null;

  const convById = new Map(server.conversations.map((c) => [c.id, c]));
  for (const c of newerConvs) {
    const prev = convById.get(c.id);
    convById.set(c.id, prev ? { ...c, messages: mergeMessages(prev.messages, c.messages) } : c);
  }
  const conversations = [
    ...newerConvs.filter((c) => !serverConvIds.has(c.id)),
    ...server.conversations.map((c) => convById.get(c.id) ?? c),
  ];

  const projectIds = new Set(server.projects.map((p) => p.id));
  const neededProjects = browser.projects.filter(
    (p) => !projectIds.has(p.id) && newerConvs.some((c) => c.projectId === p.id)
  );

  const noteById = new Map(server.notes.map((n) => [n.id, n]));
  const serverNoteIds = new Set(server.notes.map((n) => n.id));
  for (const n of newerNotes) noteById.set(n.id, n);
  const notes = [
    ...newerNotes.filter((n) => !serverNoteIds.has(n.id)),
    ...server.notes.map((n) => noteById.get(n.id) ?? n),
  ];

  return {
    ...server,
    projects: [...server.projects, ...neededProjects],
    conversations,
    notes,
    ...(browserHasNewerOverlay && browser.workGraphOverlay
      ? { workGraphOverlay: browser.workGraphOverlay }
      : {}),
  };
}

type Message = PersistedWorkspaceBundle['conversations'][number]['messages'][number];

/**
 * The browser copy keeps only a thread's last 40 messages, so it cannot replace the server's messages wholesale.
 * Keep every server message, take the browser's version of the ones it also has, and add the ones only it has.
 */
function mergeMessages(server: Message[], browser: Message[]): Message[] {
  const browserById = new Map(browser.map((m) => [m.id, m]));
  const serverIds = new Set(server.map((m) => m.id));
  return [...server.map((m) => browserById.get(m.id) ?? m), ...browser.filter((m) => !serverIds.has(m.id))];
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
    ...(bundle.workGraphOverlay ? { workGraphOverlay: bundle.workGraphOverlay } : {}),
  };
}
