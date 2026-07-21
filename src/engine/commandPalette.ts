import {
  RAT_CORE_LANES,
  formatQuotaCompact,
  type RatCoreLaneSelection,
  type RatCoreStatus,
} from './ratCoreBridge';
import type { DeskPostureMode } from './deskPosture';
import { isImeComposing, type KeyLike } from './composerKeys';
import { foldVietnamese } from './hybridSearch';
import type { WorkspaceConversation, WorkspaceProject } from './workspaceStore';

export type PaletteScope = 'all' | 'projects' | 'threads' | 'lanes' | 'actions';

export type PaletteGroup = 'Actions' | 'Agent Lanes' | 'Tools' | 'Threads' | 'Projects' | 'Drawers';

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
  /** Listed only when the query matches it (older threads), so the empty palette stays short. */
  searchOnly?: boolean;
  action:
    | { type: 'select-project'; projectId: string }
    | { type: 'create-project' }
    | { type: 'select-thread'; conversationId: string }
    | { type: 'create-thread' }
    | { type: 'select-lane'; lane: RatCoreLaneSelection }
    | { type: 'toggle-race' }
    | { type: 'toggle-stub-mode' }
    | { type: 'run-handoff' }
    | { type: 'run-trim' }
    | { type: 'toggle-sheet' }
    | { type: 'set-posture'; mode: DeskPostureMode }
    | { type: 'toggle-theme' }
    | { type: 'open-shortcuts' }
    | { type: 'open-tool'; toolId: string }
    | { type: 'manage-tools' }
    | {
        type: 'open-drawer';
        drawer: 'notebooks' | 'knowledge' | 'vitals' | 'inspector' | 'debug-terminal';
        subTab?: string;
      };
}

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
  raceMode: boolean;
  raceLanes: string[];
  sheetOpen: boolean;
  postureMode?: DeskPostureMode;
  theme: 'light' | 'dark';
  docCount: number;
  noteCount: number;
  enabledTools?: Array<{ id: string; name: string; description: string; slashCommands?: Array<{ cmd: string }> }>;
  debugTerminalEnabled?: boolean;
  stubMode?: boolean;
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
      id: 'act-toggle-stub-mode',
      group: 'Actions',
      scope: 'actions',
      title: input.stubMode ? 'Disable Stubs Mode (switch to Live)' : 'Enable Stubs Mode (zero paid API)',
      subtitle: input.stubMode
        ? 'All chat, races, Q&A, translation, and terminal proxy replies use local stubs'
        : 'Test chat, races, Q&A, translation, and terminal without calling any paid API',
      badge: input.stubMode ? 'on' : 'off',
      active: Boolean(input.stubMode),
      keywords: 'stub stubs mock offline free test zero paid api local dry run',
      action: { type: 'toggle-stub-mode' },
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
      id: 'act-trim',
      group: 'Actions',
      scope: 'actions',
      title: 'Run /trim sludge cleanup',
      subtitle: 'Drop hidden tool sludge in-place using 0 quota',
      badge: '0 quota',
      keywords: 'trim sludge diet cleanup context',
      action: { type: 'run-trim' },
    },
    {
      id: 'act-posture-sheet',
      group: 'Actions',
      scope: 'actions',
      title: 'Open Floating Desk Sheet',
      subtitle: 'Focused centered sheet between Ask-only card and Full-Screen workbench',
      badge: (input.postureMode ?? (input.sheetOpen ? 'workbench' : 'companion')) === 'sheet' ? 'active' : 'sheet',
      active: input.postureMode === 'sheet',
      keywords: 'sheet floating middle focus medium card desk posture',
      action: { type: 'set-posture', mode: 'sheet' },
    },
    {
      id: 'act-toggle-sheet',
      group: 'Actions',
      scope: 'actions',
      title:
        (input.postureMode ?? (input.sheetOpen ? 'workbench' : 'companion')) === 'workbench'
          ? 'Fold to Ask-only Companion Card'
          : 'Expand to full-height workbench',
      subtitle:
        (input.postureMode ?? (input.sheetOpen ? 'workbench' : 'companion')) === 'workbench'
          ? 'Collapse to the centered Ask-only Companion Card'
          : 'Expand into the full-height workbench with sidebar',
      keywords: 'fold unfold collapse expand companion workbench full screen',
      action: { type: 'toggle-sheet' },
    },
    {
      id: 'act-toggle-theme',
      group: 'Actions',
      scope: 'actions',
      title: input.theme === 'light' ? 'Switch to Night Ops Slate' : 'Switch to Daylight Slate',
      subtitle: 'Toggle between Daylight Slate (light) and Night Ops Slate (dark) themes',
      keywords: 'theme dark light slate daylight night ops mode',
      action: { type: 'toggle-theme' },
    },
    {
      id: 'act-shortcuts',
      group: 'Actions',
      scope: 'actions',
      title: 'Keyboard Shortcuts Reference',
      subtitle: 'Browse, filter, and trigger all desk keyboard shortcuts',
      shortcut: '⌘/',
      keywords: 'keyboard shortcuts hotkeys help keys cheatsheet reference',
      action: { type: 'open-shortcuts' },
    }
  );

  // 2. Agent Lanes (auto + all rat lanes with honest live quotas)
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

  // Every thread can be found by name; only the 12 most recent show before anything is typed.
  for (const [idx, conv] of sortedThreads.entries()) {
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

  // 5. External Tools (only enabled modules)
  if (input.enabledTools && input.enabledTools.length > 0) {
    for (const tool of input.enabledTools) {
      items.push({
        id: `tool-${tool.id}`,
        group: 'Tools',
        scope: 'actions',
        title: `Tool: ${tool.name}`,
        subtitle: tool.description,
        badge: tool.slashCommands?.[0]?.cmd.trim(),
        keywords: `tool module external ${tool.id} ${tool.name.toLowerCase()}`,
        action: { type: 'open-tool', toolId: tool.id },
      });
    }
  }
  items.push({
    id: 'tool-manage',
    group: 'Tools',
    scope: 'actions',
    title: 'Manage External Tool Modules…',
    subtitle: 'Enable or disable Documents/PDF, Notes, and Translation tools',
    keywords: 'tools plugins modules external enable disable',
    action: { type: 'manage-tools' },
  });

  // 6. Drawers
  items.push(
    {
      id: 'drawer-vitals',
      group: 'Drawers',
      scope: 'actions',
      title: 'Open Vitals, Run History & Evolve',
      subtitle: 'Inspect 7d/5h quotas, host context health, past diffs, and routing proposals',
      keywords: 'vitals diagnostics history evolve quotas logs',
      action: { type: 'open-drawer', drawer: 'vitals', subTab: 'vitals' },
    },
    {
      id: 'drawer-history',
      group: 'Drawers',
      scope: 'actions',
      title: 'Open Run History & Diffs',
      subtitle: 'Browse previous rat worktree runs and raw execution logs',
      keywords: 'history diffs runs audit worktree',
      action: { type: 'open-drawer', drawer: 'vitals', subTab: 'history' },
    },
    {
      id: 'drawer-notebooks',
      group: 'Drawers',
      scope: 'actions',
      title: 'Toggle Workspace Sidebar',
      subtitle: 'Browse projects, threads, recent runs, and external tools',
      shortcut: '⌘B',
      keywords: 'sidebar projects threads archive',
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

  if (input.debugTerminalEnabled) {
    items.push({
      id: 'drawer-debug-terminal',
      group: 'Drawers',
      scope: 'actions',
      title: 'Open Debug Terminal (Dev Only)',
      subtitle: 'Run allowlisted local workspace commands — omitted from production builds',
      shortcut: '⌃`',
      keywords: 'terminal shell console debug cli dev logs',
      action: { type: 'open-drawer', drawer: 'debug-terminal' },
    });
  }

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
