import type { UnifiedRunItem } from './runsModel';
import type { TreeData, TreeEvent } from './treeView';

export type UiMode = 'author' | 'supervise';
export type SuperviseRunFilter = 'all' | 'attention' | 'active';
export type InferredGateKind = 'budget' | 'quota' | 'question';

export interface ActivityTimelineItem {
  seq: number;
  kind: string;
  label: string;
  detail: string;
  nodeId: string | null;
  nodeTitle: string | null;
  tone: 'muted' | 'warning' | 'danger' | 'accent';
}

const UI_MODE_STORAGE_KEY = 'rat-desk-ui-mode-v1';

export interface ModeEnvironment {
  coarsePointer: boolean;
  viewportWidth: number;
}

/**
 * Pure mode default heuristic:
 * - Coarse-pointer tablets (>= 600px) default to Supervise Mode so users land
 *   in a touch-first monitoring & intervention surface without a keyboard.
 * - Fine-pointer desktops and narrow phones default to Author Mode (desktop
 *   keeps full authoring; narrow phones already use the compact mobile layout,
 *   and users can still toggle Supervise Mode manually at any width).
 */
export function detectDefaultUiMode(env: ModeEnvironment): UiMode {
  if (env.coarsePointer && env.viewportWidth >= 600) {
    return 'supervise';
  }
  return 'author';
}

export function readSavedUiMode(storage: Pick<Storage, 'getItem'> | null | undefined): UiMode | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(UI_MODE_STORAGE_KEY);
    if (raw === 'author' || raw === 'supervise') return raw;
  } catch {
    // ignore storage access errors
  }
  return null;
}

export function writeSavedUiMode(
  mode: UiMode,
  storage: Pick<Storage, 'setItem'> | null | undefined
): void {
  if (!storage) return;
  try {
    storage.setItem(UI_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage write errors
  }
}

export function resolveInitialUiMode(
  env: ModeEnvironment,
  storage?: Pick<Storage, 'getItem'> | null
): UiMode {
  const saved = readSavedUiMode(storage);
  if (saved) return saved;
  return detectDefaultUiMode(env);
}

/**
 * Count runs currently waiting on the user or failed (excluding sample runs
 * unless only sample runs exist in the list).
 */
export function computeAttentionCount(runs: UnifiedRunItem[]): number {
  const realRuns = runs.filter((r) => !r.isSample);
  const pool = realRuns.length > 0 ? realRuns : runs;
  let count = 0;
  for (const r of pool) {
    if (r.status === 'needs_you' || r.status === 'failed') {
      count += 1;
    }
  }
  return count;
}

/**
 * Filter runs for Supervise Mode quick triage tabs:
 * - 'all': all runs
 * - 'attention': needs_you or failed runs
 * - 'active': running, needs_you, or paused runs
 */
export function filterRunsBySuperviseTab(
  runs: UnifiedRunItem[],
  filter: SuperviseRunFilter
): UnifiedRunItem[] {
  if (filter === 'all') return runs;
  if (filter === 'attention') {
    return runs.filter((r) => r.status === 'needs_you' || r.status === 'failed');
  }
  return runs.filter(
    (r) => r.status === 'running' || r.status === 'needs_you' || r.status === 'paused'
  );
}

/**
 * Pick the highest-priority run currently needing user attention that is NOT
 * the currently selected run, so one tap jumps straight to the next blocked run.
 */
export function pickNextAttentionRun(
  runs: UnifiedRunItem[],
  currentRunId: string | null
): UnifiedRunItem | null {
  const attention = runs.filter((r) => r.status === 'needs_you' || r.status === 'failed');
  if (attention.length === 0) return null;
  const other = attention.find((r) => r.id !== currentRunId);
  return other ?? null;
}

/**
 * Infer whether a needs_you prompt is asking about a budget cap, quota limit,
 * or a general decision/question so one-tap buttons use the exact right label.
 */
export function inferNeedsYouGateKind(question: string | null | undefined): InferredGateKind {
  const text = (question || '').toLowerCase();
  if (!text) return 'question';
  if (/\b(budget|spend cap|cost cap|max_usd|usd cap|token cap|cap reached)\b/.test(text)) {
    return 'budget';
  }
  if (/\b(quota|rate limit|5h|weekly limit|cooldown|exhausted)\b/.test(text)) {
    return 'quota';
  }
  return 'question';
}

/**
 * Return ordered IDs of steps in a tree that need user attention, prioritizing
 * `needs_you` before `failed`.
 */
export function findIssueNodeIds(tree: TreeData | null | undefined): string[] {
  if (!tree) return [];
  const allNodes = [tree.root, ...tree.nodes];
  const needsYou: string[] = [];
  const failed: string[] = [];
  for (const n of allNodes) {
    if (n.status === 'needs_you') needsYou.push(n.id);
    else if (n.status === 'failed') failed.push(n.id);
  }
  return [...needsYou, ...failed];
}

/**
 * Pick the next issue node to jump to when tapping "Next issue" on a tablet.
 * Cycles cleanly through all `needs_you` and `failed` nodes.
 */
export function pickNextIssueNodeId(
  tree: TreeData | null | undefined,
  currentNodeId: string | null
): string | null {
  const ids = findIssueNodeIds(tree);
  if (ids.length === 0) return null;
  if (!currentNodeId) return ids[0];
  const idx = ids.indexOf(currentNodeId);
  if (idx === -1) return ids[0];
  return ids[(idx + 1) % ids.length];
}

function eventLabelAndTone(ev: TreeEvent): {
  label: string;
  tone: ActivityTimelineItem['tone'];
} {
  switch (ev.kind) {
    case 'needs_you':
      return { label: 'Needs you', tone: 'warning' };
    case 'answered':
      return { label: 'Answered', tone: 'accent' };
    case 'replan_start':
      return { label: 'Replanned step', tone: 'warning' };
    case 'node_updated':
      return { label: 'Step steered', tone: 'accent' };
    case 'node_start':
      return { label: 'Started step', tone: 'muted' };
    case 'node_end':
      if (ev.status === 'failed') return { label: 'Step failed', tone: 'danger' };
      if (ev.status === 'skipped') return { label: 'Step skipped', tone: 'muted' };
      return { label: 'Step finished', tone: 'muted' };
    case 'budget_raised':
      return { label: 'Budget raised', tone: 'accent' };
    case 'plan_start':
      return { label: 'Planning steps', tone: 'muted' };
    case 'plan_end':
      return { label: 'Plan ready', tone: 'muted' };
    case 'root_check':
      return { label: 'Final check', tone: 'muted' };
    case 'tree_start':
      return { label: 'Run started', tone: 'muted' };
    case 'tree_resume':
      return { label: 'Run resumed', tone: 'accent' };
    case 'tree_end':
      if (ev.tree_status === 'failed') return { label: 'Run failed', tone: 'danger' };
      if (ev.tree_status === 'paused' || ev.tree_status === 'cancelled') {
        return { label: ev.tree_status === 'cancelled' ? 'Run cancelled' : 'Run paused', tone: 'warning' };
      }
      return { label: 'Run finished', tone: 'muted' };
    default:
      return { label: ev.kind.replace(/_/g, ' '), tone: 'muted' };
  }
}

/**
 * Formats raw tree events into a newest-first, human-readable activity timeline
 * where each step-linked item resolves to its step title for one-tap inspection.
 */
export function formatActivityTimeline(
  events: TreeEvent[],
  tree: TreeData | null | undefined
): ActivityTimelineItem[] {
  if (!events || events.length === 0) return [];
  const nodeMap = new Map<string, string>();
  if (tree) {
    nodeMap.set(tree.root.id, (tree.root.goal || tree.goal || 'Root').split('\n')[0]);
    for (const n of tree.nodes) {
      nodeMap.set(n.id, (n.goal || n.id).split('\n')[0]);
    }
  }

  return [...events]
    .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))
    .map((ev) => {
      const { label, tone } = eventLabelAndTone(ev);
      const rawNode = ev.node && nodeMap.has(ev.node) ? ev.node : null;
      const detail = (ev.detail || ev.ask || '').trim();
      return {
        seq: ev.seq,
        kind: ev.kind,
        label,
        detail,
        nodeId: rawNode,
        nodeTitle: rawNode ? nodeMap.get(rawNode) ?? null : null,
        tone,
      };
    });
}

export type StepListFilter = 'all' | 'issues' | 'active' | 'done';

export function filterStepNodes<T extends { status: string }>(
  nodes: T[],
  filter: StepListFilter
): T[] {
  if (filter === 'all') return nodes;
  if (filter === 'issues') {
    return nodes.filter((n) => n.status === 'needs_you' || n.status === 'failed');
  }
  if (filter === 'active') {
    return nodes.filter(
      (n) =>
        n.status === 'running' ||
        n.status === 'waiting' ||
        n.status === 'needs_you' ||
        n.status === 'paused'
    );
  }
  return nodes.filter((n) => n.status === 'done' || n.status === 'skipped');
}

export interface AdjacentNodeNav {
  prevId: string | null;
  nextId: string | null;
  index: number;
  total: number;
}

export function getAdjacentNodeIds(tree: TreeData, currentNodeId: string): AdjacentNodeNav {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };
  push(tree.root.id);
  for (const n of tree.nodes) {
    const isCollapsedGroup = Boolean(n.group) && tree.nodes.some((c) => c.parent === n.id);
    if (isCollapsedGroup) continue;
    push(n.id);
  }
  const idx = ordered.indexOf(currentNodeId);
  if (idx < 0) {
    return { prevId: null, nextId: ordered[0] ?? null, index: 0, total: ordered.length };
  }
  return {
    prevId: idx > 0 ? ordered[idx - 1] : null,
    nextId: idx + 1 < ordered.length ? ordered[idx + 1] : null,
    index: idx + 1,
    total: ordered.length,
  };
}
