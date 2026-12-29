import type { WorkNode } from './workGraph';

export interface CapabilityCommit {
  hash: string;
  when: string;
  subject: string;
}

export interface CapabilityChatRef {
  id: string;
  title: string;
  archived: boolean;
  status: 'done' | 'failed' | 'needs_you';
}

export interface CapabilityNode {
  id: string;
  label: string;
  files: string[];
  fileCount: number;
  commits: CapabilityCommit[];
  chats: CapabilityChatRef[];
}

export interface CapabilityEdge {
  from: string;
  to: string;
  weight: number;
}

export interface CapabilityGraphPayload {
  available: boolean;
  source: 'live' | 'fallback';
  project: string;
  head: string;
  reason?: string;
  nodes: CapabilityNode[];
  edges: CapabilityEdge[];
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function normalizeChatStatus(raw: unknown): CapabilityChatRef['status'] {
  if (raw === 'needs_you') return 'needs_you';
  if (raw === 'failed' || raw === 'red') return 'failed';
  return 'done';
}

export function normalizeCapabilityGraphPayload(raw: unknown): CapabilityGraphPayload | null {
  const rec = asRecord(raw);
  if (!rec || rec.available !== true) return null;

  const rawNodes = Array.isArray(rec.nodes) ? rec.nodes : [];
  const nodes: CapabilityNode[] = [];
  const validIds = new Set<string>();

  for (const item of rawNodes) {
    const n = asRecord(item);
    if (!n || typeof n.id !== 'string' || !n.id.trim()) continue;
    const id = n.id.trim();
    if (validIds.has(id)) continue;
    validIds.add(id);

    const files = Array.isArray(n.files)
      ? n.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
      : [];

    const commits: CapabilityCommit[] = Array.isArray(n.commits)
      ? n.commits
          .map((c) => {
            const cr = asRecord(c);
            if (!cr) return null;
            const subject = typeof cr.subject === 'string' ? cr.subject.trim() : '';
            const hash = typeof cr.hash === 'string' ? cr.hash.trim() : '';
            if (!subject && !hash) return null;
            const when =
              typeof cr.when === 'string'
                ? cr.when
                : typeof cr.age === 'string'
                  ? cr.age
                  : '';
            return { hash: hash || 'local', when, subject: subject || hash };
          })
          .filter((c): c is CapabilityCommit => c !== null)
      : [];

    const chats: CapabilityChatRef[] = Array.isArray(n.chats)
      ? n.chats
          .map((ch) => {
            const cr = asRecord(ch);
            if (!cr) return null;
            const cid = typeof cr.id === 'string' ? cr.id.trim() : '';
            const title = typeof cr.title === 'string' ? cr.title.trim() : '';
            if (!cid && !title) return null;
            return {
              id: cid || title,
              title: title || cid,
              archived: Boolean(cr.archived),
              status: normalizeChatStatus(cr.status),
            };
          })
          .filter((c): c is CapabilityChatRef => c !== null)
      : [];

    nodes.push({
      id,
      label: typeof n.label === 'string' && n.label.trim() ? n.label.trim() : id,
      files,
      fileCount:
        typeof n.fileCount === 'number' && Number.isFinite(n.fileCount)
          ? Math.max(0, Math.round(n.fileCount))
          : files.length,
      commits,
      chats,
    });
  }

  const rawEdges = Array.isArray(rec.edges) ? rec.edges : [];
  const edgeMap = new Map<string, CapabilityEdge>();
  for (const item of rawEdges) {
    const e = asRecord(item);
    if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') continue;
    const from = e.from.trim();
    const to = e.to.trim();
    if (!from || !to || from === to || !validIds.has(from) || !validIds.has(to)) continue;
    const weight =
      typeof e.weight === 'number' && Number.isFinite(e.weight)
        ? Math.max(1, Math.round(e.weight))
        : 1;
    const key = `${from}->${to}`;
    const prev = edgeMap.get(key);
    if (prev) {
      prev.weight += weight;
    } else {
      edgeMap.set(key, { from, to, weight });
    }
  }

  const edges = Array.from(edgeMap.values()).sort(
    (a, b) => b.weight - a.weight || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)
  );

  return {
    available: true,
    source: 'live',
    project: typeof rec.project === 'string' && rec.project.trim() ? rec.project.trim() : 'repo',
    head: typeof rec.head === 'string' ? rec.head : '',
    nodes,
    edges,
  };
}

// Authentic 9-domain mirror of rat/project_map.py _RAT_CAPABILITY_DOMAINS (all 136 non-init rat/*.py modules)
const RAT_DOMAIN_SPECS: ReadonlyArray<{
  id: string;
  label: string;
  fileCount: number;
  files: string[];
  stems: ReadonlySet<string>;
  subpkgs?: ReadonlySet<string>;
}> = [
  {
    id: 'ui',
    label: 'CLI Commands & UI',
    fileCount: 33,
    files: [
      'rat/cli.py',
      'rat/shell.py',
      'rat/commands/dispatch.py',
      'rat/commands/cmd_session.py',
      'rat/commands/cmd_routing.py',
      'rat/ui/dock.py',
      'rat/ui/layout.py',
      'rat/quick_actions.py',
    ],
    stems: new Set(['cli', 'shell', 'style', 'picker', 'pastes', 'notify', 'quick_actions', 'image_info']),
    subpkgs: new Set(['commands', 'ui']),
  },
  {
    id: 'flow',
    label: 'Turn Flow & Verifier',
    fileCount: 24,
    files: [
      'rat/flow.py',
      'rat/order.py',
      'rat/proof.py',
      'rat/verifier.py',
      'rat/tree.py',
      'rat/tool_loop.py',
      'rat/turn_verify.py',
      'rat/turn_flow.py',
      'rat/watcher.py',
      'rat/skills.py',
    ],
    stems: new Set([
      'flow', 'order', 'proof', 'ask', 'check_finder', 'verifier', 'tree', 'tool_loop',
      'turn_flow', 'turn_spec', 'turn_host', 'turn_log', 'turn_verify', 'turn_plan',
      'turn_context', 'turn_record', 'turn_events', 'turn_adapter', 'turn_budget',
      'outcomes', 'graph', 'intent', 'skills', 'watcher', 'retry',
    ]),
  },
  {
    id: 'routing',
    label: 'Routing, Models & Eval',
    fileCount: 14,
    files: [
      'rat/routing.py',
      'rat/learned_router.py',
      'rat/lanes.py',
      'rat/model_ladder.py',
      'rat/automode.py',
      'rat/optimal_stopping.py',
      'rat/evals.py',
      'rat/probe.py',
    ],
    stems: new Set([
      'routing', 'learned_router', 'routing_log', 'route_control', 'lanes', 'model_ladder',
      'models', 'escalation', 'automode', 'resource_policy', 'optimal_stopping',
      'evals', 'evolve', 'probe',
    ]),
  },
  {
    id: 'adapters',
    label: 'Provider Adapters',
    fileCount: 7,
    files: [
      'rat/adapters/base.py',
      'rat/adapters/claude_code.py',
      'rat/adapters/agy.py',
      'rat/adapters/codex.py',
      'rat/adapters/gemini.py',
      'rat/adapters/ollama.py',
      'rat/warm_pool.py',
    ],
    stems: new Set(['warm_pool', 'agy', 'claude_code', 'codex', 'gemini', 'ollama']),
    subpkgs: new Set(['adapters']),
  },
  {
    id: 'diet',
    label: 'Token Diet & Context',
    fileCount: 12,
    files: [
      'rat/token_diet.py',
      'rat/token_diet_radar.py',
      'rat/token_diet_surgical.py',
      'rat/multilang_slicer.py',
      'rat/context_controller.py',
      'rat/prompt_cache.py',
      'rat/handoff.py',
      'rat/rolling_summary.py',
    ],
    stems: new Set([
      'token_diet', 'token_diet_radar', 'token_diet_surgical', 'prompt_cache', 'prompting',
      'context_controller', 'context_guard', 'context', 'rolling_summary', 'handoff',
      'log_compressor', 'multilang_slicer', 'slicer', 'tokens',
    ]),
  },
  {
    id: 'vitals',
    label: 'Health, Quota & Cost',
    fileCount: 12,
    files: [
      'rat/health.py',
      'rat/vitals.py',
      'rat/quota_store.py',
      'rat/quota_screen.py',
      'rat/budget_guard.py',
      'rat/cost_report.py',
      'rat/efficiency.py',
      'rat/pricing.py',
    ],
    stems: new Set([
      'health', 'vitals', 'quota_store', 'quota_screen', 'agy_usage',
      'budget_guard', 'cost_report', 'cost_backfill', 'efficiency', 'pricing',
      'reset_log', 'runlog',
    ]),
  },
  {
    id: 'safety',
    label: 'Rules, Worktrees & Safety',
    fileCount: 12,
    files: [
      'rat/rules.py',
      'rat/rule_maker.py',
      'rat/secret_guard.py',
      'rat/permissions.py',
      'rat/worktree.py',
      'rat/leaf_space.py',
      'rat/hooks.py',
      'rat/patch.py',
    ],
    stems: new Set([
      'rules', 'rule_maker', 'secret_guard', 'permissions', 'hooks', 'patch', 'envfile',
      'worktree', 'leaf_space', 'lifeline', 'clean', 'park', 'exit_codes',
    ]),
  },
  {
    id: 'map',
    label: 'Archive, Board & Map',
    fileCount: 9,
    files: [
      'rat/project_map.py',
      'rat/board.py',
      'rat/archive.py',
      'rat/archive_state.py',
      'rat/line.py',
      'rat/coupling.py',
      'rat/search.py',
      'rat/project_files.py',
      'rat/github_ctx.py',
    ],
    stems: new Set([
      'archive', 'archive_state', 'board', 'line', 'project_map', 'coupling',
      'search', 'project_files', 'github_ctx',
    ]),
  },
  {
    id: 'store',
    label: 'Store, Engine & Ledger',
    fileCount: 13,
    files: [
      'rat/store.py',
      'rat/session.py',
      'rat/engine.py',
      'rat/application.py',
      'rat/runtime.py',
      'rat/config.py',
      'rat/ledger.py',
      'rat/procs.py',
      'rat/jobs.py',
    ],
    stems: new Set([
      'store', 'session', 'engine', 'application', 'runtime', 'config', 'jsonio',
      'procs', 'execution_contracts', 'jobs', 'subchat', 'ledger', 'log',
    ]),
  },
];

// Measured real static AST import counts across all 136 non-init rat/*.py files
const RAT_FALLBACK_EDGES: readonly CapabilityEdge[] = [
  { from: 'ui', to: 'store', weight: 60 },
  { from: 'flow', to: 'store', weight: 38 },
  { from: 'ui', to: 'routing', weight: 30 },
  { from: 'ui', to: 'safety', weight: 23 },
  { from: 'ui', to: 'flow', weight: 19 },
  { from: 'ui', to: 'vitals', weight: 18 },
  { from: 'vitals', to: 'store', weight: 17 },
  { from: 'flow', to: 'safety', weight: 14 },
  { from: 'map', to: 'store', weight: 13 },
  { from: 'routing', to: 'flow', weight: 12 },
  { from: 'routing', to: 'store', weight: 10 },
  { from: 'diet', to: 'store', weight: 10 },
  { from: 'safety', to: 'store', weight: 10 },
  { from: 'flow', to: 'diet', weight: 10 },
  { from: 'flow', to: 'adapters', weight: 9 },
  { from: 'ui', to: 'diet', weight: 7 },
  { from: 'map', to: 'flow', weight: 6 },
  { from: 'adapters', to: 'safety', weight: 5 },
  { from: 'vitals', to: 'routing', weight: 5 },
  { from: 'diet', to: 'vitals', weight: 2 },
];

const ECP_FALLBACK_NODES: readonly Omit<CapabilityNode, 'chats'>[] = [
  {
    id: 'ecp/vision',
    label: 'Vision',
    files: ['ecp/vision/encoder.py', 'ecp/vision/tracker.py', 'ecp/vision/frames.py'],
    fileCount: 7,
    commits: [{ hash: 'a91c4e2', when: '2d ago', subject: 'Tighten frame buffer pooling in vision encoder' }],
  },
  {
    id: 'ecp/audio',
    label: 'Audio',
    files: ['ecp/audio/vad.py', 'ecp/audio/spectrogram.py'],
    fileCount: 5,
    commits: [{ hash: '8f3b110', when: '4d ago', subject: 'Reduce VAD latency on 16kHz streams' }],
  },
  {
    id: 'ecp/local_ai',
    label: 'Local AI',
    files: ['ecp/local_ai/runtime.py', 'ecp/local_ai/quant.py', 'ecp/local_ai/cache.py'],
    fileCount: 6,
    commits: [{ hash: 'c42d09a', when: '1d ago', subject: 'Add INT4 weight cache warmup for local inference' }],
  },
  {
    id: 'ecp/arbitration',
    label: 'Arbitration',
    files: ['ecp/arbitration/policy.py', 'ecp/arbitration/scorer.py', 'ecp/arbitration/gate.py'],
    fileCount: 5,
    commits: [{ hash: 'e71f2bc', when: '18h ago', subject: 'Balance cross-modal confidence weighting' }],
  },
  {
    id: 'ecp/memory',
    label: 'Memory',
    files: ['ecp/memory/episodic.py', 'ecp/memory/index.py'],
    fileCount: 4,
    commits: [{ hash: '52b891e', when: '3d ago', subject: 'Cap episodic ring buffer to 2048 spans' }],
  },
  {
    id: 'ecp/core',
    label: 'Core Bus',
    files: ['ecp/core/bus.py', 'ecp/core/types.py', 'ecp/core/clock.py'],
    fileCount: 6,
    commits: [{ hash: '19d0f44', when: '5d ago', subject: 'Make monotonic clock injectable across modules' }],
  },
];

const ECP_FALLBACK_EDGES: readonly CapabilityEdge[] = [
  { from: 'ecp/arbitration', to: 'ecp/vision', weight: 6 },
  { from: 'ecp/arbitration', to: 'ecp/audio', weight: 5 },
  { from: 'ecp/arbitration', to: 'ecp/local_ai', weight: 7 },
  { from: 'ecp/arbitration', to: 'ecp/memory', weight: 4 },
  { from: 'ecp/vision', to: 'ecp/core', weight: 8 },
  { from: 'ecp/audio', to: 'ecp/core', weight: 5 },
  { from: 'ecp/local_ai', to: 'ecp/core', weight: 6 },
  { from: 'ecp/memory', to: 'ecp/core', weight: 4 },
];

function stemOfFile(filePath: string): string {
  const clean = filePath.replace(/^\.?\//, '');
  const base = clean.includes('/') ? clean.slice(clean.lastIndexOf('/') + 1) : clean;
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
}

function subpkgOfRatFile(filePath: string): string | null {
  const clean = filePath.replace(/^\.?\//, '').toLowerCase();
  const parts = clean.split('/');
  if (parts.length >= 3 && parts[0] === 'rat') {
    return parts[1];
  }
  return null;
}

function fileMatchesRatSpec(
  filePath: string,
  spec: (typeof RAT_DOMAIN_SPECS)[number]
): boolean {
  const sub = subpkgOfRatFile(filePath);
  if (sub && spec.subpkgs?.has(sub)) return true;
  return spec.stems.has(stemOfFile(filePath));
}

function toCapabilityChatRef(node: WorkNode): CapabilityChatRef {
  return {
    id: node.id,
    title: node.title,
    archived: Boolean(node.archived),
    status: normalizeChatStatus(node.status),
  };
}

function formatAgeFromMinutes(mins: number): string {
  if (mins < 60) return `${Math.max(1, Math.round(mins))}m ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / (60 * 24))}d ago`;
}

/**
 * Builds a deterministic 0-token fallback Capability Graph when RAT core is offline or in sample mode.
 * Chats are tied ONLY when a WorkNode's touched files genuinely map to that capability domain
 * (empty domains legitimately have `chats: []` — never invents fake chats).
 */
export function buildFallbackCapabilityGraph(
  repoId: string,
  repoNodes: readonly WorkNode[] = []
): CapabilityGraphPayload {
  const lower = repoId.trim().toLowerCase();
  const realNodes = repoNodes.filter((n) => !n.isCollapsedStack);

  if (lower === 'rat') {
    const nodes: CapabilityNode[] = RAT_DOMAIN_SPECS.map((spec) => {
      const tiedNodes = realNodes.filter((wn) =>
        wn.files.some((f) => fileMatchesRatSpec(f.path, spec))
      );
      const fileSet = new Set(spec.files);
      for (const wn of tiedNodes) {
        for (const f of wn.files) {
          if (fileMatchesRatSpec(f.path, spec)) fileSet.add(f.path);
        }
      }
      const commits: CapabilityCommit[] = tiedNodes.slice(0, 3).map((wn) => ({
        hash: wn.id.slice(0, 7),
        when: formatAgeFromMinutes(wn.updatedMinutesAgo),
        subject: wn.title,
      }));
      return {
        id: spec.id,
        label: spec.label,
        files: Array.from(fileSet).sort(),
        fileCount: Math.max(spec.fileCount, fileSet.size),
        commits,
        chats: tiedNodes.map(toCapabilityChatRef),
      };
    });

    return {
      available: true,
      source: 'fallback',
      project: repoId,
      head: 'sample',
      nodes,
      edges: [...RAT_FALLBACK_EDGES],
    };
  }

  if (lower === 'embodied-crossmodal-perception' || lower === 'ecp') {
    const nodes: CapabilityNode[] = ECP_FALLBACK_NODES.map((spec) => {
      const prefix = `${spec.id.toLowerCase()}/`;
      const tiedNodes = realNodes.filter((wn) =>
        wn.files.some((f) => f.path.replace(/^\.?\//, '').toLowerCase().startsWith(prefix))
      );
      return {
        ...spec,
        chats: tiedNodes.map(toCapabilityChatRef),
      };
    });
    return {
      available: true,
      source: 'fallback',
      project: repoId,
      head: 'sample',
      nodes,
      edges: [...ECP_FALLBACK_EDGES],
    };
  }

  // Generic deterministic fallback for any other repo: group strictly by touched top-level directory
  const byDir = new Map<string, { files: Set<string>; nodes: WorkNode[] }>();
  for (const wn of realNodes) {
    const dirs = new Set<string>();
    for (const f of wn.files) {
      const clean = f.path.replace(/^\.?\//, '');
      if (!clean) continue;
      const slash = clean.indexOf('/');
      const dir = slash > 0 ? clean.slice(0, slash) : 'root';
      dirs.add(dir);
      let entry = byDir.get(dir);
      if (!entry) {
        entry = { files: new Set(), nodes: [] };
        byDir.set(dir, entry);
      }
      entry.files.add(clean);
    }
    for (const dir of dirs) {
      byDir.get(dir)!.nodes.push(wn);
    }
  }

  const nodes: CapabilityNode[] = Array.from(byDir.entries())
    .sort((a, b) => b[1].files.size - a[1].files.size || a[0].localeCompare(b[0]))
    .map(([dir, info]) => ({
      id: dir,
      label: dir === 'root' ? 'Repository Root' : dir.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      files: Array.from(info.files).sort(),
      fileCount: info.files.size,
      commits: info.nodes.slice(0, 3).map((wn) => ({
        hash: wn.id.slice(0, 7),
        when: formatAgeFromMinutes(wn.updatedMinutesAgo),
        subject: wn.title,
      })),
      chats: info.nodes.map(toCapabilityChatRef),
    }));

  // Infer lightweight co-change edges when a work node spans two domains
  const coEdgeMap = new Map<string, CapabilityEdge>();
  for (const wn of realNodes) {
    const dirs = Array.from(
      new Set(
        wn.files
          .map((f) => {
            const clean = f.path.replace(/^\.?\//, '');
            const slash = clean.indexOf('/');
            return slash > 0 ? clean.slice(0, slash) : 'root';
          })
          .filter((d) => byDir.has(d))
      )
    ).sort();
    for (let i = 0; i < dirs.length - 1; i++) {
      const key = `${dirs[i]}->${dirs[i + 1]}`;
      const prev = coEdgeMap.get(key);
      if (prev) prev.weight += 1;
      else coEdgeMap.set(key, { from: dirs[i], to: dirs[i + 1], weight: 1 });
    }
  }

  return {
    available: true,
    source: 'fallback',
    project: repoId,
    head: 'sample',
    nodes,
    edges: Array.from(coEdgeMap.values()),
  };
}

export interface CapabilityLayoutNode {
  node: CapabilityNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CapabilityLayoutEdge {
  id: string;
  from: string;
  to: string;
  weight: number;
  path: string;
  midX: number;
  midY: number;
  strokeWidth: number;
  isBackEdge: boolean;
}

export interface CapabilityLayoutResult {
  width: number;
  height: number;
  nodes: CapabilityLayoutNode[];
  edges: CapabilityLayoutEdge[];
  connectedByNodeId: Record<string, Set<string>>;
  edgeIdsByNodeId: Record<string, Set<string>>;
}

export function computeCapabilityLayout(
  rawNodes: readonly CapabilityNode[],
  rawEdges: readonly CapabilityEdge[]
): CapabilityLayoutResult {
  if (rawNodes.length === 0) {
    return { width: 0, height: 0, nodes: [], edges: [], connectedByNodeId: {}, edgeIdsByNodeId: {} };
  }

  const NODE_W = 196;
  const NODE_H = 66;
  const COL_GAP = 64;
  const ROW_GAP = 22;
  const PAD_X = 24;
  const PAD_Y = 24;

  const byId = new Map(rawNodes.map((n) => [n.id, n]));
  const validEdges = rawEdges.filter((e) => e.from !== e.to && byId.has(e.from) && byId.has(e.to));

  const layer = new Map<string, number>();
  for (const n of rawNodes) layer.set(n.id, 0);
  for (let pass = 0; pass < rawNodes.length; pass++) {
    let changed = false;
    for (const e of validEdges) {
      const next = Math.min(4, (layer.get(e.from) ?? 0) + 1);
      if (next > (layer.get(e.to) ?? 0)) {
        layer.set(e.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const cols = new Map<number, CapabilityNode[]>();
  for (const n of rawNodes) {
    const col = layer.get(n.id) ?? 0;
    const list = cols.get(col) ?? [];
    list.push(n);
    cols.set(col, list);
  }

  const sortedCols = Array.from(cols.keys()).sort((a, b) => a - b);
  const maxRows = Math.max(1, ...sortedCols.map((c) => cols.get(c)!.length));
  const totalHeight = PAD_Y * 2 + maxRows * NODE_H + (maxRows - 1) * ROW_GAP;
  const totalWidth = PAD_X * 2 + sortedCols.length * NODE_W + Math.max(0, sortedCols.length - 1) * COL_GAP;

  const placed: CapabilityLayoutNode[] = [];
  const placedById = new Map<string, CapabilityLayoutNode>();

  sortedCols.forEach((col, ci) => {
    const items = cols.get(col)!;
    const colH = items.length * NODE_H + (items.length - 1) * ROW_GAP;
    const startY = Math.round((totalHeight - colH) / 2);
    const x = PAD_X + ci * (NODE_W + COL_GAP);
    items.forEach((node, ri) => {
      const item: CapabilityLayoutNode = {
        node,
        x,
        y: startY + ri * (NODE_H + ROW_GAP),
        width: NODE_W,
        height: NODE_H,
      };
      placed.push(item);
      placedById.set(node.id, item);
    });
  });

  const connectedByNodeId: Record<string, Set<string>> = {};
  const edgeIdsByNodeId: Record<string, Set<string>> = {};
  for (const n of rawNodes) {
    connectedByNodeId[n.id] = new Set([n.id]);
    edgeIdsByNodeId[n.id] = new Set();
  }

  const edges: CapabilityLayoutEdge[] = [];
  for (const e of validEdges) {
    const a = placedById.get(e.from);
    const b = placedById.get(e.to);
    if (!a || !b) continue;
    const isBackEdge = a.x >= b.x;
    const x1 = isBackEdge ? a.x + a.width / 2 : a.x + a.width;
    const y1 = isBackEdge ? a.y : a.y + a.height / 2;
    const x2 = isBackEdge ? b.x + b.width / 2 : b.x;
    const y2 = isBackEdge ? b.y : b.y + b.height / 2;
    const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
    const path = isBackEdge
      ? `M ${x1} ${y1} C ${x1} ${y1 - 36}, ${x2} ${y2 - 36}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    const midX = (x1 + x2) / 2;
    const midY = isBackEdge ? Math.min(y1, y2) - 26 : (y1 + y2) / 2;
    const id = `cap-edge-${e.from}-${e.to}`;
    edges.push({
      id,
      from: e.from,
      to: e.to,
      weight: e.weight,
      path,
      midX,
      midY,
      strokeWidth: Math.min(3, 1.1 + Math.log2(Math.max(1, e.weight)) * 0.55),
      isBackEdge,
    });
    connectedByNodeId[e.from].add(e.to);
    connectedByNodeId[e.to].add(e.from);
    edgeIdsByNodeId[e.from].add(id);
    edgeIdsByNodeId[e.to].add(id);
  }

  return { width: totalWidth, height: totalHeight, nodes: placed, edges, connectedByNodeId, edgeIdsByNodeId };
}

