import {
  RAT_CORE_LANES,
  formatQuotaCompact,
  type RatCoreLaneSelection,
  type RatCoreStatus,
} from './ratCoreBridge';
import type { WorkspaceConversation, WorkspaceProject } from './workspaceStore';

export type PaletteScope = 'all' | 'projects' | 'threads' | 'lanes' | 'actions';

export type PaletteGroup = 'Actions' | 'Agent Lanes' | 'Threads' | 'Projects' | 'Drawers';

export interface PaletteItem {
  id: string;
  group: PaletteGroup;
  scope: Exclude<PaletteScope, 'all'>;
  title: string;
  subtitle?: string;
  badge?: string;
  shortcut?: string;
  active?: boolean;
  keywords?: string;
  action:
    | { type: 'select-project'; projectId: string }
    | { type: 'create-project' }
    | { type: 'select-thread'; conversationId: string }
    | { type: 'create-thread' }
    | { type: 'select-lane'; lane: RatCoreLaneSelection }
    | { type: 'toggle-race' }
    | { type: 'run-handoff' }
    | { type: 'toggle-sheet' }
    | { type: 'toggle-theme' }
    | { type: 'open-drawer'; drawer: 'notebooks' | 'knowledge' | 'vitals' | 'inspector'; subTab?: string };
}

/**
 * Lightweight fuzzy subsequence scorer:
 * - Exact prefix matches rank highest
 * - Substring matches rank next
 * - Ordered character subsequence matches rank cleanly below
 * - Returns -1 when there is no match
 */
export function scoreFuzzyMatch(query: string, candidate: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 100;
  const text = candidate.toLowerCase();
  if (!text) return -1;

  if (text === q) return 1000;
  if (text.startsWith(q)) return 820 - Math.min(200, text.length - q.length);

  const subIdx = text.indexOf(q);
  if (subIdx >= 0) {
    const wordBoundaryBonus = subIdx === 0 || /[\s\-_/:]/.test(text[subIdx - 1]) ? 120 : 0;
    return 600 + wordBoundaryBonus - subIdx * 2;
  }

  let qi = 0;
  let score = 300;
  let consecutive = 0;
  for (let ti = 0; ti < text.length && qi < q.length; ti += 1) {
    if (text[ti] === q[qi]) {
      qi += 1;
      consecutive += 1;
      score += 18 + consecutive * 6;
      if (ti === 0 || /[\s\-_/:]/.test(text[ti - 1])) {
        score += 22;
      }
    } else {
      consecutive = 0;
      score -= 1;
    }
  }
  return qi === q.length ? Math.max(1, score) : -1;
}

export interface BuildPaletteInput {
  projects: WorkspaceProject[];
  activeProjectId: string;
  conversations: WorkspaceConversation[];
  activeConversationId: string;
  pinnedLane: RatCoreLaneSelection;
  status: RatCoreStatus | null;
  raceMode: boolean;
  raceLanes: string[];
  sheetOpen: boolean;
  theme: 'light' | 'dark';
  docCount: number;
  noteCount: number;
}

export function buildPaletteItems(input: BuildPaletteInput): PaletteItem[] {
  const items: PaletteItem[] = [];

  // 1. Quick Actions
  items.push(
    {
      id: 'act-new-thread',
      group: 'Actions',
      scope: 'actions',
      title: 'New coding thread',
      subtitle: 'Start a fresh conversation in the active project',
      shortcut: 'New',
      keywords: 'chat conversation fresh clear reset',
      action: { type: 'create-thread' },
    },
    {
      id: 'act-toggle-race',
      group: 'Actions',
      scope: 'actions',
      title: input.raceMode ? 'Disable parallel --race mode' : 'Enable parallel --race mode',
      subtitle: input.raceMode
        ? `Currently staging ${input.raceLanes.join(' vs ')}`
        : `Run ${input.raceLanes.join(' vs ')} on isolated git worktrees`,
      badge: input.raceMode ? 'on' : 'off',
      active: input.raceMode,
      keywords: 'race multi-agent parallel worktree verify',
      action: { type: 'toggle-race' },
    },
    {
      id: 'act-handoff',
      group: 'Actions',
      scope: 'actions',
      title: 'Run /handoff context compression',
      subtitle: 'Compress active session context using 0 cloud quota',
      badge: '0 quota',
      keywords: 'compress handoff rot context health memory',
      action: { type: 'run-handoff' },
    },
    {
      id: 'act-toggle-sheet',
      group: 'Actions',
      scope: 'actions',
      title: input.sheetOpen ? 'Fold workspace sheet' : 'Unfold workspace sheet',
      subtitle: input.sheetOpen
        ? 'Collapse down to the quiet floating Chuột dock'
        : 'Expand the unified coding and orchestration stream',
      keywords: 'fold unfold collapse expand dock',
      action: { type: 'toggle-sheet' },
    },
    {
      id: 'act-toggle-theme',
      group: 'Actions',
      scope: 'actions',
      title: input.theme === 'light' ? 'Switch to Lantern Evening (Dark)' : 'Switch to Linen Paper (Light)',
      subtitle: 'Toggle between warm sunlit linen and candlelight dark theme',
      keywords: 'theme dark light linen lantern mode',
      action: { type: 'toggle-theme' },
    }
  );

  // 2. Agent Lanes (auto + all rat_core lanes with honest live quotas)
  const autoRouteAgent = input.status?.route?.agent;
  items.push({
    id: 'lane-auto',
    group: 'Agent Lanes',
    scope: 'lanes',
    title: 'Lane: auto',
    subtitle: autoRouteAgent
      ? `Auto-triage active · currently routes to ${autoRouteAgent}`
      : 'Auto-triage between local answers and healthiest agent',
    badge: autoRouteAgent ?? 'auto',
    active: input.pinnedLane === 'auto',
    keywords: 'agent router lane auto triage',
    action: { type: 'select-lane', lane: 'auto' },
  });

  for (const lane of RAT_CORE_LANES) {
    const rt = input.status?.runtimes.find(
      (r) => r.name === (lane === 'agy-cheap' ? 'agy-gemini' : lane)
    );
    const quota = rt ? formatQuotaCompact(rt) : 'off';
    items.push({
      id: `lane-${lane}`,
      group: 'Agent Lanes',
      scope: 'lanes',
      title: `Lane: ${lane}`,
      subtitle: rt?.available
        ? rt.note || 'Available local or cloud runtime'
        : 'Offline in current environment',
      badge: quota,
      active: input.pinnedLane === lane,
      keywords: `agent lane model quota ${lane}`,
      action: { type: 'select-lane', lane },
    });
  }

  // 3. Threads (Active project first, non-archived)
  const sortedThreads = [...input.conversations]
    .filter((c) => !c.archived)
    .sort((a, b) => {
      const aInProj = a.projectId === input.activeProjectId ? 1 : 0;
      const bInProj = b.projectId === input.activeProjectId ? 1 : 0;
      if (aInProj !== bInProj) return bInProj - aInProj;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  for (const conv of sortedThreads.slice(0, 12)) {
    const proj = input.projects.find((p) => p.id === conv.projectId);
    items.push({
      id: `thread-${conv.id}`,
      group: 'Threads',
      scope: 'threads',
      title: conv.title,
      subtitle: `${proj?.name ?? 'Project'} · ${conv.messages.length} msg${conv.messages.length === 1 ? '' : 's'}`,
      active: conv.id === input.activeConversationId,
      keywords: `chat thread session ${proj?.name ?? ''}`,
      action: { type: 'select-thread', conversationId: conv.id },
    });
  }

  // 4. Projects
  for (const proj of input.projects) {
    const count = input.conversations.filter((c) => c.projectId === proj.id && !c.archived).length;
    items.push({
      id: `proj-${proj.id}`,
      group: 'Projects',
      scope: 'projects',
      title: proj.name,
      subtitle: proj.description || `${count} active thread${count === 1 ? '' : 's'}`,
      badge: `${count}`,
      active: proj.id === input.activeProjectId,
      keywords: 'project workspace repo folder',
      action: { type: 'select-project', projectId: proj.id },
    });
  }

  items.push({
    id: 'proj-create',
    group: 'Projects',
    scope: 'projects',
    title: 'Create or manage projects…',
    subtitle: 'Open the Notebooks drawer to add a new project workspace',
    shortcut: '⌘B',
    keywords: 'new project folder notebook create',
    action: { type: 'create-project' },
  });

  // 5. Quiet Drawers
  items.push(
    {
      id: 'drawer-vitals',
      group: 'Drawers',
      scope: 'actions',
      title: 'Open Vitals, Run History & Evolve',
      subtitle: 'Inspect 7d/5h quotas, host context rot, past diffs, and routing proposals',
      keywords: 'vitals diagnostics history evolve quotas logs',
      action: { type: 'open-drawer', drawer: 'vitals', subTab: 'vitals' },
    },
    {
      id: 'drawer-history',
      group: 'Drawers',
      scope: 'actions',
      title: 'Open Run History & Diffs',
      subtitle: 'Browse previous rat_core worktree runs and raw execution logs',
      keywords: 'history diffs runs audit worktree',
      action: { type: 'open-drawer', drawer: 'vitals', subTab: 'history' },
    },
    {
      id: 'drawer-knowledge',
      group: 'Drawers',
      scope: 'actions',
      title: 'Open Knowledge Drawer (Docs, Notes, Translate)',
      subtitle: `${input.docCount} indexed doc${input.docCount === 1 ? '' : 's'} · ${input.noteCount} note${input.noteCount === 1 ? '' : 's'}`,
      keywords: 'knowledge documents pdf notes translate glossary',
      action: { type: 'open-drawer', drawer: 'knowledge', subTab: 'documents' },
    },
    {
      id: 'drawer-notebooks',
      group: 'Drawers',
      scope: 'actions',
      title: 'Open Notebooks Drawer',
      subtitle: 'Manage projects, rename, archive, or delete conversations',
      shortcut: '⌘B',
      keywords: 'sidebar notebooks conversations archive',
      action: { type: 'open-drawer', drawer: 'notebooks' },
    },
    {
      id: 'drawer-inspector',
      group: 'Drawers',
      scope: 'actions',
      title: 'Open Execution Trace Inspector',
      subtitle: 'Inspect route decisions, stdout/stderr, and verification evidence',
      shortcut: '⌘I',
      keywords: 'trace inspector debug stdout verification',
      action: { type: 'open-drawer', drawer: 'inspector' },
    }
  );

  return items;
}

export function filterPaletteItems(
  items: PaletteItem[],
  query: string,
  scope: PaletteScope
): PaletteItem[] {
  const scoped = scope === 'all' ? items : items.filter((item) => item.scope === scope);
  const q = query.trim();
  if (!q) return scoped;

  return scoped
    .map((item) => {
      const titleScore = scoreFuzzyMatch(q, item.title);
      const subScore = item.subtitle ? scoreFuzzyMatch(q, item.subtitle) * 0.65 : -1;
      const kwScore = item.keywords ? scoreFuzzyMatch(q, item.keywords) * 0.55 : -1;
      const best = Math.max(titleScore, subScore, kwScore);
      return { item, score: best };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}
