import {
  RAT_CORE_LANES,
  formatQuotaCompact,
  type RatCoreAgentName,
  type RatCoreLaneSelection,
  type RatCoreStatus,
} from './ratCoreBridge';
import { isImeComposing, type KeyLike } from './composerKeys';
import { foldVietnamese } from './hybridSearch';
import type { WorkspaceConversation, WorkspaceProject } from './workspaceStore';

export type PaletteScope = 'all' | 'projects' | 'threads' | 'lanes' | 'actions';

export type PaletteGroup = 'Actions' | 'Agent Lanes' | 'Tools' | 'Threads' | 'Projects';

export const HANDLED_PALETTE_ACTIONS = [
  'select-project',
  'create-project',
  'select-thread',
  'create-thread',
  'select-lane',
  'toggle-ui-mode',
  'toggle-stub-mode',
  'run-handoff',
  'run-trim',
  'manage-tools',
] as const;

export type HandledPaletteActionType = (typeof HANDLED_PALETTE_ACTIONS)[number];

export type PaletteAction =
  | { type: 'select-project'; projectId: string }
  | { type: 'create-project' }
  | { type: 'select-thread'; conversationId: string }
  | { type: 'create-thread' }
  | { type: 'select-lane'; lane: RatCoreLaneSelection }
  | { type: 'toggle-ui-mode' }
  | { type: 'toggle-stub-mode' }
  | { type: 'run-handoff' }
  | { type: 'run-trim' }
  | { type: 'manage-tools' };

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
  /** Listed only when the query matches it (older runs), so the empty palette stays short. */
  searchOnly?: boolean;
  action: PaletteAction;
}

const PLAIN_MODEL_NAME: Record<RatCoreAgentName, string> = {
  'agy-claude': 'Claude (quota)',
  'agy-gemini': 'Gemini (quota)',
  'agy-orch': 'Orchestrator (quota)',
  'agy-cheap': 'Fast Gemini (quota)',
  claude: 'Claude',
  gemini: 'Gemini',
  ollama: 'Ollama (local)',
};

/**
 * Lightweight fuzzy subsequence scorer:
 * - Exact prefix matches rank highest
 * - Substring matches rank next
 * - Ordered character subsequence matches rank cleanly below
 * - Returns -1 when there is no match
 */
export function scoreFuzzyMatch(query: string, candidate: string): number {
  // Accent-free and NFD (macOS) titles match what was typed: "du an" finds "Dự án".
  const q = foldVietnamese(query.trim());
  if (!q) return 100;
  const text = foldVietnamese(candidate);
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
  stubMode?: boolean;
  uiMode?: 'author' | 'supervise';
  /** Legacy optional fields kept for call-site compatibility. */
  raceMode?: boolean;
  raceLanes?: string[];
  sheetOpen?: boolean;
  postureMode?: string;
  theme?: 'light' | 'dark';
  docCount?: number;
  noteCount?: number;
  enabledTools?: Array<{ id: string; name: string; description: string; slashCommands?: Array<{ cmd: string }> }>;
  debugTerminalEnabled?: boolean;
}

export function buildPaletteItems(input: BuildPaletteInput): PaletteItem[] {
  const items: PaletteItem[] = [];

  // 1. Actions (only entries with real handlers in App.tsx)
  items.push(
    {
      id: 'act-new-thread',
      group: 'Actions',
      scope: 'actions',
      title: 'New run',
      subtitle: 'Start a fresh run in the active project',
      keywords: 'new chat run fresh clear reset',
      action: { type: 'create-thread' },
    },
    {
      id: 'act-toggle-ui-mode',
      group: 'Actions',
      scope: 'actions',
      title: input.uiMode === 'supervise' ? 'Switch to Author mode' : 'Switch to Supervise mode',
      subtitle:
        input.uiMode === 'supervise'
          ? 'Desktop layout with docked composer and sidebar'
          : 'Touch-first layout for monitoring and approvals',
      keywords: 'supervise author tablet touch mode switch layout',
      action: { type: 'toggle-ui-mode' },
    },
    {
      id: 'act-toggle-stub-mode',
      group: 'Actions',
      scope: 'actions',
      title: input.stubMode ? 'Turn off stubs' : 'Turn on stubs',
      subtitle: input.stubMode
        ? 'Switch back to live model replies'
        : 'Use local placeholder replies instead of live models',
      badge: input.stubMode ? 'on' : 'off',
      active: Boolean(input.stubMode),
      keywords: 'stub stubs mock offline free test local dry run',
      action: { type: 'toggle-stub-mode' },
    },
    {
      id: 'act-handoff',
      group: 'Actions',
      scope: 'actions',
      title: 'Compress session context',
      subtitle: 'Run /handoff using zero cloud quota',
      badge: '0 quota',
      keywords: 'compress handoff context memory',
      action: { type: 'run-handoff' },
    },
    {
      id: 'act-trim',
      group: 'Actions',
      scope: 'actions',
      title: 'Trim session history',
      subtitle: 'Drop old tool output using zero cloud quota',
      badge: '0 quota',
      keywords: 'trim diet cleanup context history',
      action: { type: 'run-trim' },
    },
    {
      id: 'tool-manage',
      group: 'Tools',
      scope: 'actions',
      title: 'Open Settings',
      subtitle: 'Projects, backups, archived runs, and stubs',
      keywords: 'settings projects archive export import stubs',
      action: { type: 'manage-tools' },
    }
  );

  // 2. Models (auto + all RAT core models with live quotas)
  const autoRouteAgent = input.status?.route?.agent;
  const autoRouteLabel =
    autoRouteAgent && autoRouteAgent in PLAIN_MODEL_NAME
      ? PLAIN_MODEL_NAME[autoRouteAgent as RatCoreAgentName]
      : autoRouteAgent;
  items.push({
    id: 'lane-auto',
    group: 'Agent Lanes',
    scope: 'lanes',
    title: 'Model: Auto',
    subtitle: autoRouteLabel
      ? `Currently picks ${autoRouteLabel}`
      : 'Pick the best available model automatically',
    badge: autoRouteAgent ?? 'auto',
    active: input.pinnedLane === 'auto',
    keywords: 'model agent router auto automatic',
    action: { type: 'select-lane', lane: 'auto' },
  });

  for (const lane of RAT_CORE_LANES) {
    const rt = input.status?.runtimes.find(
      (r) => r.name === (lane === 'agy-cheap' ? 'agy-gemini' : lane)
    );
    const quota = rt ? formatQuotaCompact(rt) : 'off';
    const label = PLAIN_MODEL_NAME[lane];
    items.push({
      id: `lane-${lane}`,
      group: 'Agent Lanes',
      scope: 'lanes',
      title: `Model: ${label}`,
      subtitle: rt?.available
        ? rt.note || 'Available in this environment'
        : 'Offline in this environment',
      badge: quota,
      active: input.pinnedLane === lane,
      keywords: `model agent quota ${lane} ${label.toLowerCase()}`,
      action: { type: 'select-lane', lane },
    });
  }

  // 3. Runs (Active project first, non-archived)
  const sortedRuns = [...input.conversations]
    .filter((c) => !c.archived)
    .sort((a, b) => {
      const aInProj = a.projectId === input.activeProjectId ? 1 : 0;
      const bInProj = b.projectId === input.activeProjectId ? 1 : 0;
      if (aInProj !== bInProj) return bInProj - aInProj;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  // Every run can be found by name; only the 12 most recent show before anything is typed.
  for (const [idx, conv] of sortedRuns.entries()) {
    const proj = input.projects.find((p) => p.id === conv.projectId);
    items.push({
      id: `thread-${conv.id}`,
      group: 'Threads',
      scope: 'threads',
      title: conv.title,
      subtitle: `${proj?.name ?? 'Project'} · ${conv.messages.length} ${conv.messages.length === 1 ? 'message' : 'messages'}`,
      active: conv.id === input.activeConversationId,
      keywords: `chat run session ${proj?.name ?? ''}`,
      action: { type: 'select-thread', conversationId: conv.id },
      ...(idx >= 12 ? { searchOnly: true } : {}),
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
      subtitle: proj.description || `${count} ${count === 1 ? 'run' : 'runs'}`,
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
    title: 'New project',
    subtitle: 'Create a new project',
    keywords: 'new project folder create',
    action: { type: 'create-project' },
  });

  return items;
}

export function filterPaletteItems(
  items: PaletteItem[],
  query: string,
  scope: PaletteScope
): PaletteItem[] {
  const scoped = scope === 'all' ? items : items.filter((item) => item.scope === scope);
  const q = query.trim();
  if (!q) return scoped.filter((item) => !item.searchOnly);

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

export type PaletteKeyIntent = 'close' | 'next' | 'prev' | 'run';

/** Keys the palette acts on; a key that confirms an IME (Telex/VNI) word belongs to the IME. */
export function paletteKeyIntent(e: KeyLike): PaletteKeyIntent | null {
  if (isImeComposing(e)) return null;
  if (e.key === 'Escape') return 'close';
  if (e.key === 'ArrowDown') return 'next';
  if (e.key === 'ArrowUp') return 'prev';
  if (e.key === 'Enter') return 'run';
  return null;
}
