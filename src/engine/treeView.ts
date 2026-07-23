// The /tree viewer's data: one saved tree and its ordered event log, read from the RAT state dir.
// Mirrors rat/ui/tree_view.py: every state is a word, quota lanes show tokens and pay-per-token lanes show dollars.

export type NodeStatus = 'waiting' | 'running' | 'needs_you' | 'done' | 'failed' | 'skipped';

export interface TreeNode {
  id: string;
  goal: string;
  files?: string[];
  depends_on?: string[];
  check?: string;
  parent?: string;
  group?: boolean;
  status: NodeStatus | string;
  attempts?: number;
  replans?: number;
  result?: string;
  error_lines?: string[];
  changed_files?: string[];
  diff_stat?: string;
  diff?: string;
  cost_usd?: number;
  tokens?: number;
  calls?: number;
  seconds?: number;
  model?: string;
  lane?: string;
}

export interface TreeData {
  id: string;
  goal: string;
  workdir?: string;
  root_check?: string;
  status: string;
  phase?: string;
  reason?: string;
  plan_why?: string;
  created?: number;
  updated?: number;
  seq?: number;
  root: TreeNode;
  nodes: TreeNode[];
  budget: { max_usd: number; max_tokens: number; spent_usd: number; spent_tokens: number; calls: number };
}

export interface TreeEvent {
  seq: number;
  t?: number;
  kind: string;
  node?: string;
  parent?: string;
  depth?: number;
  goal?: string;
  status?: string;
  detail?: string;
  tree_status?: string;
  phase?: string;
  ask?: string;
}

export interface TreeSummary {
  id: string;
  goal: string;
  status: string;
  phase?: string;
  spent_usd: number;
  spent_tokens: number;
  leaves: number;
  done: number;
  updated?: number;
}

export const STATE_WORD: Record<string, string> = {
  waiting: 'waiting',
  running: 'running',
  needs_you: 'needs you',
  done: 'done',
  failed: 'failed',
  skipped: 'skipped',
};

export const STATE_MARK: Record<string, string> = {
  waiting: '·',
  running: '▸',
  needs_you: '?',
  done: '✓',
  failed: '✗',
  skipped: '⊘',
};

export const TREE_WORD: Record<string, string> = {
  running: 'running',
  needs_you: 'needs you',
  done: 'done',
  failed: 'failed',
  unverified: 'done, unverified',
  stopped: 'stopped at the cap',
  paused: 'paused for quota',
  cancelled: 'cancelled',
};

const PHASE_WORD: Record<string, string> = {
  direct: 'trying it directly',
  plan: 'planning',
  leaves: 'running steps',
  root_check: 'final check',
};

export const LIVE = new Set(['running', 'needs_you']);

/** The root (the direct attempt) first, then each top-level node followed by its children, in plan order. */
export function orderedNodes(tree: TreeData): TreeNode[] {
  const out: TreeNode[] = [tree.root];
  for (const g of tree.nodes.filter((n) => !n.parent)) {
    out.push(g);
    out.push(...tree.nodes.filter((n) => n.parent === g.id));
  }
  return out;
}

export function depth(n: TreeNode): number {
  return n.id === 'root' ? 0 : n.parent ? 2 : 1;
}

/** Same rule as rat.lanes.quota_pool: Claude Code and Antigravity lanes draw on a plan's quota. */
export function onQuota(n: TreeNode): boolean {
  const lane = (n.lane || '').toLowerCase();
  return lane === 'claude' || lane.startsWith('agy-');
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.floor(n / 1000)}k`;
  return String(n);
}

export function spendLabel(n: TreeNode): string {
  if (!n.calls) return '';
  if (onQuota(n) || (!n.cost_usd && n.tokens)) return fmtTokens(n.tokens || 0);
  return `$${(n.cost_usd || 0).toFixed(2)}`;
}

export function fmtSecs(s: number | undefined): string {
  const v = Math.max(0, Math.floor(s || 0));
  if (v < 60) return `${v}s`;
  if (v < 3600) return `${Math.floor(v / 60)}m${String(v % 60).padStart(2, '0')}`;
  return `${Math.floor(v / 3600)}h${String(Math.floor((v % 3600) / 60)).padStart(2, '0')}`;
}

export function shortModel(model: string | undefined): string {
  let m = (model || '').trim();
  if (!m || m === 'default') return '';
  if (m.startsWith('claude-')) m = m.slice('claude-'.length);
  for (const sfx of ['-xhigh', '-medium', '-low', '-high', '-max']) {
    if (m.endsWith(sfx)) m = m.slice(0, -sfx.length);
  }
  return m.replace('-5-5', '-5.5');
}

export function leafCount(tree: TreeData): { done: number; total: number } {
  const leaves = tree.nodes.filter((n) => !n.group);
  return { done: leaves.filter((n) => n.status === 'done').length, total: leaves.length };
}

/** One header line: tree id · status · phase (steps n/m) · spend. */
export function headerParts(tree: TreeData): string[] {
  const parts = [`tree ${tree.id}`, TREE_WORD[tree.status] ?? tree.status];
  if (LIVE.has(tree.status) && tree.phase && PHASE_WORD[tree.phase]) {
    const { done, total } = leafCount(tree);
    parts.push(PHASE_WORD[tree.phase] + (tree.phase === 'leaves' ? ` ${done}/${total}` : ''));
  }
  const all = [tree.root, ...tree.nodes].filter((n) => n.calls);
  if (all.length && all.every(onQuota)) parts.push(`${fmtTokens(tree.budget.spent_tokens)} tokens`);
  else parts.push(`$${tree.budget.spent_usd.toFixed(2)} of $${tree.budget.max_usd.toFixed(2)}`);
  return parts;
}

/** A tree's spend in the list: dollars when it paid any, else the quota tokens it used. */
export function treeSpend(t: Pick<TreeSummary, 'spent_usd' | 'spent_tokens'>): string {
  if (t.spent_usd > 0 || !t.spent_tokens) return `$${t.spent_usd.toFixed(2)}`;
  return `${fmtTokens(t.spent_tokens)} tokens`;
}

/** Add newly polled events to the log, in seq order, without repeats. */
export function mergeEvents(have: TreeEvent[], fresh: TreeEvent[]): TreeEvent[] {
  if (!fresh.length) return have;
  const seen = new Set(have.map((e) => e.seq));
  const out = have.concat(fresh.filter((e) => !seen.has(e.seq)));
  out.sort((a, b) => a.seq - b.seq);
  return out;
}

/** One event as a line for the log, like format_event in rat/tree.py. */
export function eventLine(e: TreeEvent): string {
  const node = e.node || '';
  const d = e.detail || '';
  switch (e.kind) {
    case 'tree_start':
      // rat/tree.py puts the tree's goal in detail (the event has no node).
      return `tree started: ${d || e.goal || ''}`.trim();
    case 'tree_resume':
      return 'tree resumed';
    case 'node_start':
      return `${node} started${d ? `: ${d}` : ''}`;
    case 'node_end':
      return `${node} ${STATE_WORD[e.status || ''] ?? e.status ?? ''}${d ? `: ${d}` : ''}`;
    case 'plan_start':
      return 'planning';
    case 'plan_invalid':
      return `plan rejected: ${d}`;
    case 'plan_end':
      return `plan: ${d}`;
    case 'replan_start':
      return `replanning ${node}: ${d}`;
    case 'replan_end':
      return `replanned ${node}: ${d}`;
    case 'budget_warning':
    case 'budget_raised':
      return `budget: ${d}`;
    case 'needs_you':
      return `${node} needs you: ${d}`;
    case 'answered':
      return `${node}: ${d}`;
    case 'root_check':
      return `final check ${d}`;
    case 'tree_end':
      return `tree ${TREE_WORD[e.tree_status || ''] ?? e.tree_status ?? 'ended'}${d ? `: ${d}` : ''}`;
    default:
      return `${e.kind} ${node} ${d}`.trim();
  }
}

/** Events about one node (or all, for the root). */
export function eventsFor(events: TreeEvent[], nodeId: string): TreeEvent[] {
  if (nodeId === 'root') return events;
  return events.filter((e) => e.node === nodeId);
}

/** `#/trees` or `#/trees/<id>` -> the tree id ('' for the list), or null when the hash is not the viewer's. */
export function treeRoute(hash: string): string | null {
  const m = /^#\/trees(?:\/([a-f0-9]{4,32}))?\/?$/.exec(hash || '');
  return m ? (m[1] ?? '') : null;
}
