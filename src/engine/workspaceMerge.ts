/**
 * Three-way merge of the saved workspace (threads, notes, projects, tools, work graph overlay) when another tab or
 * device saved since this one last synced (PUT /api/workspace answered 409).
 *
 * `base` is the copy this tab last synced, `local` is what it wants to save, `remote` is what the server holds now.
 * Per item (by id, by key, or by set member):
 * - added on either side: kept (added on both: the local one);
 * - changed on one side only: that side's version;
 * - changed on both sides: the local one (a thread's messages are merged one level down, so neither side's new
 *   messages are lost);
 * - deleted on one side and unchanged on the other: deleted;
 * - deleted on one side and changed on the other: the changed one is kept, so no edit is lost.
 * Pure; no argument is changed.
 */
import { buildWorkspaceBundle, normalizeWorkspaceBundle, type PersistedWorkspaceBundle } from './workspaceSync';
import type { WorkGraphOverlay } from './workGraph';
import type { WorkspaceSnapshot } from './workspaceStore';
import type { SmartNote } from '../types';
import type { ExternalToolId } from '../tools/registry';

// Key order aside: an item read back from the server file and the same item rebuilt in the tab can list keys differently
const sortedKeys = (_key: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value;
const same = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(a, sortedKeys) === JSON.stringify(b, sortedKeys);

function pick<T>(base: T | undefined, local: T | undefined, remote: T | undefined, inBase: boolean): T | undefined {
  if (!inBase) return local !== undefined ? local : remote;
  if (local === undefined) return remote === undefined || same(remote, base) ? undefined : remote;
  if (remote === undefined) return same(local, base) ? undefined : local;
  if (same(local, base)) return remote;
  return local;
}

/** Whole-value merge: the side that changed it; both changed, the local one. */
export function mergeValue<T>(base: T | undefined, local: T | undefined, remote: T | undefined): T | undefined {
  if (same(local, base)) return remote;
  if (same(remote, base)) return local;
  return local;
}

/**
 * Lists of items with an id. Order: the local order, and an item only the remote side has goes right after the item
 * that comes before it on the remote side (first when none does), so new threads at the top stay at the top.
 */
export function mergeById<T extends { id: string }>(
  base: readonly T[] | undefined,
  local: readonly T[] | undefined,
  remote: readonly T[] | undefined,
  mergeBoth?: (base: T, local: T, remote: T) => T
): T[] {
  const b = new Map((base ?? []).map((x) => [x.id, x]));
  const l = new Map((local ?? []).map((x) => [x.id, x]));
  const r = new Map((remote ?? []).map((x) => [x.id, x]));
  const resolve = (id: string): T | undefined => {
    const bx = b.get(id);
    const lx = l.get(id);
    const rx = r.get(id);
    if (bx && lx && rx && mergeBoth && !same(lx, bx) && !same(rx, bx)) return mergeBoth(bx, lx, rx);
    return pick(bx, lx, rx, b.has(id));
  };
  const out: T[] = [];
  const placed = new Set<string>();
  for (const x of local ?? []) {
    const v = resolve(x.id);
    if (v !== undefined) {
      out.push(v);
      placed.add(x.id);
    }
  }
  let anchor: string | null = null;
  for (const x of remote ?? []) {
    if (placed.has(x.id)) {
      anchor = x.id;
      continue;
    }
    if (l.has(x.id)) continue; // resolved to deleted above
    const v = resolve(x.id);
    if (v === undefined) continue;
    const at = anchor === null ? 0 : out.findIndex((y) => y.id === anchor) + 1;
    out.splice(at, 0, v);
    placed.add(x.id);
    anchor = x.id;
  }
  return out;
}

/** Objects used as maps (nodePatches, positions, archiveItems): key by key. */
export function mergeRecord<V>(
  base: Readonly<Record<string, V>> | undefined,
  local: Readonly<Record<string, V>> | undefined,
  remote: Readonly<Record<string, V>> | undefined
): Record<string, V> {
  const b = base ?? {};
  const l = local ?? {};
  const r = remote ?? {};
  const out: Record<string, V> = {};
  const keys = new Set([...Object.keys(l), ...Object.keys(r)]);
  for (const k of keys) {
    const has = (o: object) => Object.prototype.hasOwnProperty.call(o, k);
    const v = pick(has(b) ? b[k] : undefined, has(l) ? l[k] : undefined, has(r) ? r[k] : undefined, has(b));
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Lists used as sets (removed ids, binned keys, edges): a member added on either side stays, one dropped on either side goes. */
export function mergeSet<T>(
  base: readonly T[] | undefined,
  local: readonly T[] | undefined,
  remote: readonly T[] | undefined,
  keyOf: (x: T) => string = (x) => JSON.stringify(x)
): T[] {
  const b = new Set((base ?? []).map(keyOf));
  const r = new Set((remote ?? []).map(keyOf));
  const l = new Set((local ?? []).map(keyOf));
  const out: T[] = [];
  const seen = new Set<string>();
  for (const x of [...(local ?? []), ...(remote ?? [])]) {
    const k = keyOf(x);
    if (seen.has(k)) continue;
    seen.add(k);
    const inL = l.has(k);
    const inR = r.has(k);
    if (b.has(k) && !(inL && inR)) continue; // dropped on one side
    out.push(x);
  }
  return out;
}

type Conversation = PersistedWorkspaceBundle['conversations'][number];

function mergeConversation(base: Conversation, local: Conversation, remote: Conversation): Conversation {
  const { messages: bm, ...bRest } = base;
  const { messages: lm, ...lRest } = local;
  const { messages: rm, ...rRest } = remote;
  const fields = mergeRecord(
    bRest as unknown as Record<string, unknown>,
    lRest as unknown as Record<string, unknown>,
    rRest as unknown as Record<string, unknown>
  ) as unknown as Omit<Conversation, 'messages'>;
  // A thread reads in time order: messages both tabs added interleave by when they were written
  const at = (m: { createdAt?: string }) => {
    const t = m.createdAt ? Date.parse(m.createdAt) : NaN;
    return Number.isFinite(t) ? t : null;
  };
  const merged = mergeById(bm, lm, rm);
  const messages = merged.every((m) => at(m) !== null)
    ? merged
        .map((m, i) => ({ m, i }))
        .sort((x, y) => at(x.m)! - at(y.m)! || x.i - y.i)
        .map((x) => x.m)
    : merged;
  const latest = [local.updatedAt, remote.updatedAt].filter(Boolean).sort().pop();
  return { ...fields, ...(latest ? { updatedAt: latest } : {}), messages } as Conversation;
}

export function mergeWorkGraphOverlay(
  base: WorkGraphOverlay | undefined,
  local: WorkGraphOverlay | undefined,
  remote: WorkGraphOverlay | undefined
): WorkGraphOverlay | undefined {
  if (!local || !remote) return pick(base, local, remote, base !== undefined);
  if (same(local, remote)) return local;
  if (!base) base = { version: local.version, addedNodes: [], addedEdges: [], nodePatches: {}, positions: {} };
  if (same(local, base)) return remote;
  if (same(remote, base)) return local;
  const edgeKey = (e: { fromId: string; toId: string }) => `${e.fromId}->${e.toId}`;
  const groupKey = (g: readonly string[]) => [...g].sort().join('\u0000');
  const out: WorkGraphOverlay = {
    ...remote,
    ...local,
    addedNodes: mergeById(base.addedNodes, local.addedNodes, remote.addedNodes),
    addedEdges: mergeSet(base.addedEdges, local.addedEdges, remote.addedEdges, edgeKey),
    nodePatches: mergeRecord(base.nodePatches, local.nodePatches, remote.nodePatches),
    positions: mergeRecord(base.positions, local.positions, remote.positions),
  };
  const optional = <K extends keyof WorkGraphOverlay>(key: K, value: WorkGraphOverlay[K] | undefined) => {
    if (value === undefined || (Array.isArray(value) && value.length === 0 && !local[key] && !remote[key])) delete out[key];
    else out[key] = value as WorkGraphOverlay[K];
  };
  optional('removedEdges', mergeSet(base.removedEdges, local.removedEdges, remote.removedEdges, edgeKey));
  optional('removedNodeIds', mergeSet(base.removedNodeIds, local.removedNodeIds, remote.removedNodeIds, String));
  optional('collapsedGroups', mergeSet(base.collapsedGroups, local.collapsedGroups, remote.collapsedGroups, groupKey));
  optional('binnedKeys', mergeSet(base.binnedKeys, local.binnedKeys, remote.binnedKeys, String));
  optional('groups', local.groups || remote.groups ? mergeById(base.groups, local.groups, remote.groups) : undefined);
  optional(
    'archiveItems',
    local.archiveItems || remote.archiveItems ? mergeRecord(base.archiveItems, local.archiveItems, remote.archiveItems) : undefined
  );
  const stamp = [local.updatedAt, remote.updatedAt].filter(Boolean).sort().pop();
  if (stamp) out.updatedAt = stamp;
  return out;
}

/**
 * The workspace to save after a 409: both tabs' work kept. `base` null means this tab never synced (nothing is
 * treated as deleted then). The active project and thread are this tab's own choice and stay local when they still
 * exist.
 */
export function mergeWorkspaceBundles(
  base: PersistedWorkspaceBundle | null,
  local: PersistedWorkspaceBundle,
  remote: PersistedWorkspaceBundle
): PersistedWorkspaceBundle {
  const projects = mergeById(base?.projects, local.projects, remote.projects);
  const conversations = mergeById(base?.conversations, local.conversations, remote.conversations, mergeConversation);
  const notes = mergeById(base?.notes, local.notes, remote.notes);
  const enabledToolIds = mergeValue(base?.enabledToolIds, local.enabledToolIds, remote.enabledToolIds) ?? local.enabledToolIds;
  const workGraphOverlay = mergeWorkGraphOverlay(base?.workGraphOverlay, local.workGraphOverlay, remote.workGraphOverlay);

  const fallbackProjects = projects.length > 0 ? projects : local.projects;
  const fallbackConversations = conversations.length > 0 ? conversations : local.conversations;
  const activeProjectId = fallbackProjects.some((p) => p.id === local.activeProjectId)
    ? local.activeProjectId
    : fallbackProjects.some((p) => p.id === remote.activeProjectId)
      ? remote.activeProjectId
      : fallbackProjects[0]?.id ?? local.activeProjectId;
  const activeConversationId = fallbackConversations.some((c) => c.id === local.activeConversationId)
    ? local.activeConversationId
    : fallbackConversations.find((c) => c.projectId === activeProjectId && !c.archived)?.id ??
      fallbackConversations[0]?.id ??
      local.activeConversationId;

  return {
    version: 1,
    updatedAt: [local.updatedAt, remote.updatedAt].sort().pop() ?? local.updatedAt,
    projects: fallbackProjects,
    activeProjectId,
    conversations: fallbackConversations,
    activeConversationId,
    notes,
    enabledToolIds,
    ...(workGraphOverlay ? { workGraphOverlay } : {}),
  };
}

const withoutStamp = (b: PersistedWorkspaceBundle) => ({ ...b, updatedAt: '' });

/** True when the two bundles hold the same workspace (their save time aside). */
export function sameWorkspace(a: PersistedWorkspaceBundle, b: PersistedWorkspaceBundle): boolean {
  return same(withoutStamp(a), withoutStamp(b));
}

export interface WorkspaceState {
  snapshot: WorkspaceSnapshot;
  notes: SmartNote[];
  enabledToolIds: ExternalToolId[];
}

/**
 * After a merged save, bring this tab's state up to it: the merge applied to what the tab holds now, so an edit made
 * while the save was on its way is kept too (three-way again, with what was sent as the base). Threads the merge left
 * as they were keep their in-memory copy (with image previews the saved copy leaves out), and so does anything the
 * saved bundle does not carry. Null when the tab already shows it.
 */
export function adoptMergedWorkspace(
  sent: PersistedWorkspaceBundle,
  current: WorkspaceState,
  merged: PersistedWorkspaceBundle
): { state: WorkspaceState; matchesSaved: boolean } | null {
  const now = buildWorkspaceBundle(current.snapshot, current.notes, current.enabledToolIds, merged.updatedAt);
  const next = mergeWorkspaceBundles(sent, now, merged);
  if (sameWorkspace(next, now)) return null;
  const nowById = new Map(now.conversations.map((c) => [c.id, c]));
  const liveById = new Map(current.snapshot.conversations.map((c) => [c.id, c]));
  const conversations = next.conversations.map((c) => {
    const live = liveById.get(c.id);
    return live && same(nowById.get(c.id), c) ? live : c;
  });
  const snapshot: WorkspaceSnapshot = {
    ...current.snapshot,
    projects: next.projects,
    conversations,
    activeProjectId: next.activeProjectId,
    activeConversationId: next.activeConversationId,
    workGraphOverlay: next.workGraphOverlay,
  };
  if (!next.workGraphOverlay) delete snapshot.workGraphOverlay;
  return {
    state: { snapshot, notes: next.notes, enabledToolIds: next.enabledToolIds },
    matchesSaved: sameWorkspace(next, merged),
  };
}

export interface WorkspacePutResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

/**
 * PUT the workspace naming the revision it is based on. On 409 (another tab or device saved since) merge with the
 * server's copy (three-way against `base`, the copy last synced) and try again on the server's revision.
 * `saved` is what the server now holds; `revision` is null from a server that keeps no revisions.
 */
export async function saveWorkspaceMerging(params: {
  local: PersistedWorkspaceBundle;
  base: PersistedWorkspaceBundle | null;
  baseRevision: number;
  put: (body: PersistedWorkspaceBundle & { baseRevision: number }) => Promise<WorkspacePutResponse>;
  attempts?: number;
}): Promise<{ ok: true; saved: PersistedWorkspaceBundle; revision: number | null } | { ok: false }> {
  let toSave = params.local;
  let base = params.base;
  let baseRevision = params.baseRevision;
  for (let attempt = 0; attempt < (params.attempts ?? 4); attempt++) {
    const resp = await params.put({ ...toSave, baseRevision });
    if (resp.status === 409) {
      const data = (await resp.json().catch(() => null)) as { workspace?: unknown; revision?: unknown } | null;
      if (typeof data?.revision !== 'number') return { ok: false };
      const remote = normalizeWorkspaceBundle(data.workspace);
      if (remote) {
        toSave = mergeWorkspaceBundles(base, toSave, remote);
        base = remote;
      }
      baseRevision = data.revision;
      continue;
    }
    if (!resp.ok) return { ok: false };
    const data = (await resp.json().catch(() => null)) as { revision?: unknown } | null;
    return { ok: true, saved: toSave, revision: typeof data?.revision === 'number' ? data.revision : null };
  }
  return { ok: false };
}
