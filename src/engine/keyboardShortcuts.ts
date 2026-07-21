/**
 * Pure keyboard shortcut catalog, filtering, and live key-press matcher
 * for the RAT Desk interactive Keyboard Shortcut Reference modal (⌘/).
 */

export type ShortcutCategory =
  | 'navigation'
  | 'composer'
  | 'agents'
  | 'decide';

export type ShortcutFilterCategory = 'all' | ShortcutCategory;

export type ShortcutActionId =
  | 'open-palette'
  | 'open-projects'
  | 'open-threads'
  | 'toggle-sidebar'
  | 'toggle-inspector'
  | 'cycle-mode'
  | 'toggle-race'
  | 'open-vitals'
  | 'toggle-theme'
  | 'focus-composer';

export interface KeyboardShortcutItem {
  id: string;
  category: ShortcutCategory;
  keys: string[];
  pcKeys?: string[];
  title: string;
  description: string;
  context?: string;
  keywords?: string;
  actionId?: ShortcutActionId;
  actionLabel?: string;
  /** Used for live key-press highlighting inside the reference modal */
  matchKey?: {
    key: string;
    mod?: boolean;
    shift?: boolean;
  };
}

export const SHORTCUT_CATEGORIES: Array<{
  id: ShortcutFilterCategory;
  label: string;
}> = [
  { id: 'all', label: 'All' },
  { id: 'navigation', label: 'Navigation' },
  { id: 'composer', label: 'Composer' },
  { id: 'agents', label: 'Agents & Races' },
  { id: 'decide', label: 'You Decide' },
];

export const KEYBOARD_SHORTCUTS: KeyboardShortcutItem[] = [
  // Navigation
  {
    id: 'nav-palette',
    category: 'navigation',
    keys: ['⌘', 'K'],
    pcKeys: ['Ctrl', 'K'],
    title: 'Open Command Palette',
    description: 'Fuzzy-jump across projects, threads, agent lanes, drawers, and external tools.',
    context: 'Global',
    keywords: 'search jump command menu find',
    actionId: 'open-palette',
    actionLabel: 'Open',
    matchKey: { key: 'k', mod: true },
  },
  {
    id: 'nav-projects',
    category: 'navigation',
    keys: ['⌘', 'P'],
    pcKeys: ['Ctrl', 'P'],
    title: 'Jump to Projects',
    description: 'Open Command Palette pre-filtered to workspace projects.',
    context: 'Global',
    keywords: 'workspace repo folder switch project',
    actionId: 'open-projects',
    actionLabel: 'Open',
    matchKey: { key: 'p', mod: true },
  },
  {
    id: 'nav-threads',
    category: 'navigation',
    keys: ['⌘', 'O'],
    pcKeys: ['Ctrl', 'O'],
    title: 'Jump to Threads',
    description: 'Open Command Palette pre-filtered to recent coding threads.',
    context: 'Global',
    keywords: 'conversation chat history session switch',
    actionId: 'open-threads',
    actionLabel: 'Open',
    matchKey: { key: 'o', mod: true },
  },
  {
    id: 'nav-sidebar',
    category: 'navigation',
    keys: ['⌘', 'B'],
    pcKeys: ['Ctrl', 'B'],
    title: 'Toggle Workspace Sidebar',
    description: 'Expand into Full-Screen Workbench or collapse the left notebooks sidebar.',
    context: 'Global',
    keywords: 'notebooks left panel drawer expand workbench',
    actionId: 'toggle-sidebar',
    actionLabel: 'Toggle',
    matchKey: { key: 'b', mod: true },
  },
  {
    id: 'nav-inspector',
    category: 'navigation',
    keys: ['⌘', 'I'],
    pcKeys: ['Ctrl', 'I'],
    title: 'Toggle Execution Trace Inspector',
    description: 'Inspect routing decisions, stdout/stderr, raw logs, and verification stamps.',
    context: 'Global',
    keywords: 'trace debug stdout stderr logs verify',
    actionId: 'toggle-inspector',
    actionLabel: 'Toggle',
    matchKey: { key: 'i', mod: true },
  },
  {
    id: 'nav-shortcuts',
    category: 'navigation',
    keys: ['⌘', '/'],
    pcKeys: ['Ctrl', '/'],
    title: 'Keyboard Shortcuts Reference',
    description: 'Open or close this interactive keyboard shortcut guide.',
    context: 'Global',
    keywords: 'help hotkeys cheatsheet keys reference',
    matchKey: { key: '/', mod: true },
  },
  {
    id: 'nav-escape',
    category: 'navigation',
    keys: ['Esc'],
    title: 'Close Active Overlay or Stop Stream',
    description: 'Closes open modals, drawers, popovers, or halts an active streaming reply.',
    context: 'Global',
    keywords: 'dismiss cancel abort stop close',
    matchKey: { key: 'escape' },
  },

  // Composer
  {
    id: 'comp-send',
    category: 'composer',
    keys: ['↵'],
    title: 'Send Prompt or Run Slash Command',
    description: 'Submits your prompt, attaches staged files, or runs the typed /command.',
    context: 'Composer',
    keywords: 'enter submit message execute',
    actionId: 'focus-composer',
    actionLabel: 'Focus',
    matchKey: { key: 'enter' },
  },
  {
    id: 'comp-newline',
    category: 'composer',
    keys: ['⇧', '↵'],
    pcKeys: ['Shift', 'Enter'],
    title: 'Insert New Line',
    description: 'Adds a line break inside the composer without sending.',
    context: 'Composer',
    keywords: 'multiline break paragraph textarea',
    matchKey: { key: 'enter', shift: true },
  },
  {
    id: 'comp-slash',
    category: 'composer',
    keys: ['/'],
    title: 'Slash Command Autocomplete',
    description: 'Browse /build, /plan, /race, /trim, /handoff, /vitals, and enabled tool commands.',
    context: 'Start of composer',
    keywords: 'commands autocomplete menu slash tools',
    actionId: 'focus-composer',
    actionLabel: 'Focus',
    matchKey: { key: '/' },
  },
  {
    id: 'comp-slash-nav',
    category: 'composer',
    keys: ['↑', '↓', 'Tab'],
    title: 'Navigate & Accept Slash Suggestion',
    description: 'Move through matching slash commands and accept the highlighted command.',
    context: 'Slash menu open',
    keywords: 'arrows complete select suggestion',
    matchKey: { key: 'tab' },
  },
  {
    id: 'comp-clear',
    category: 'composer',
    keys: ['Esc', 'Esc'],
    title: 'Clear Composer Draft',
    description: 'When no popover is open, press Esc twice to clear the draft text; on an empty draft Esc disarms race mode.',
    context: 'Composer',
    keywords: 'reset empty clear draft',
  },

  // Agents & Races
  {
    id: 'agent-mode',
    category: 'agents',
    keys: ['⇧', 'Tab'],
    pcKeys: ['Shift', 'Tab'],
    title: 'Cycle Execution Mode',
    description: 'Rotates between build, plan, architect, and ask session modes.',
    context: 'Composer',
    keywords: 'build plan architect ask mode switch',
    actionId: 'cycle-mode',
    actionLabel: 'Cycle',
    matchKey: { key: 'tab', shift: true },
  },
  {
    id: 'agent-race',
    category: 'agents',
    keys: ['⌘', '⇧', 'R'],
    pcKeys: ['Ctrl', 'Shift', 'R'],
    title: 'Toggle Parallel Race Mode',
    description: 'Arms or disarms isolated git worktree multi-agent racing on your next prompt.',
    context: 'Composer',
    keywords: 'race parallel worktree multi-agent verify',
    actionId: 'toggle-race',
    actionLabel: 'Toggle',
    matchKey: { key: 'r', mod: true, shift: true },
  },
  {
    id: 'agent-vitals',
    category: 'agents',
    keys: ['/vitals'],
    title: 'Open Health, Quotas & Run History',
    description: 'Check 7d/5h quotas, run-out ETAs, context drift, and recent diffs.',
    context: 'Slash command',
    keywords: 'quota eta vitals health diagnostics',
    actionId: 'open-vitals',
    actionLabel: 'Open',
  },
  {
    id: 'agent-theme',
    category: 'agents',
    keys: ['Theme'],
    title: 'Switch Daylight Slate / Night Ops Slate',
    description: 'Toggle between Daylight Slate (light) and Night Ops Slate (dark) themes.',
    context: 'Header / Palette',
    keywords: 'dark light slate daylight night ops sun moon appearance',
    actionId: 'toggle-theme',
    actionLabel: 'Toggle',
  },

  // You Decide
  {
    id: 'decide-quick-pick',
    category: 'decide',
    keys: ['1', '–', '9'],
    title: 'Instant 1-Key Decision Answer',
    description:
      'When an agent ends with a "You Decide" box and your composer is empty, press 1–9 to send that option immediately.',
    context: 'Empty composer',
    keywords: 'ask option choose number quick reply recommended',
    matchKey: { key: '1' },
  },
  {
    id: 'decide-custom-reply',
    category: 'decide',
    keys: ['Space', '…'],
    title: 'Type a Custom Reply Instead',
    description:
      'Start typing any text (or a leading space) to bypass 1-key option shortcuts and enter numbers normally.',
    context: 'Pending You Decide box',
    keywords: 'ask override freeform reply numbers',
    actionId: 'focus-composer',
    actionLabel: 'Focus',
  },
];

export function filterKeyboardShortcuts(
  items: KeyboardShortcutItem[],
  query: string,
  category: ShortcutFilterCategory
): KeyboardShortcutItem[] {
  const byCategory =
    category === 'all' ? items : items.filter((item) => item.category === category);
  const q = query.trim().toLowerCase();
  if (!q) return byCategory;

  const tokens = q.split(/\s+/).filter(Boolean);
  return byCategory.filter((item) => {
    const haystack = [
      item.title,
      item.description,
      item.context ?? '',
      item.keywords ?? '',
      item.keys.join(' '),
      (item.pcKeys ?? []).join(' '),
      item.category,
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function groupKeyboardShortcuts(
  items: KeyboardShortcutItem[]
): Array<{ category: ShortcutCategory; label: string; items: KeyboardShortcutItem[] }> {
  const order: Array<{ category: ShortcutCategory; label: string }> = [
    { category: 'navigation', label: 'Navigation & Overlays' },
    { category: 'composer', label: 'Composer & Slash Commands' },
    { category: 'agents', label: 'Agents, Modes & Races' },
    { category: 'decide', label: 'You Decide Quick Replies' },
  ];

  const grouped: Array<{
    category: ShortcutCategory;
    label: string;
    items: KeyboardShortcutItem[];
  }> = [];

  for (const entry of order) {
    const matching = items.filter((item) => item.category === entry.category);
    if (matching.length > 0) {
      grouped.push({
        category: entry.category,
        label: entry.label,
        items: matching,
      });
    }
  }
  return grouped;
}

export function matchShortcutFromKeyEvent(
  items: KeyboardShortcutItem[],
  event: { key: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean }
): KeyboardShortcutItem | null {
  if (event.altKey) return null;
  const key = event.key.toLowerCase();
  const mod = Boolean(event.metaKey || event.ctrlKey);
  const shift = Boolean(event.shiftKey);

  // Digit 1-9 without modifiers highlights the You Decide 1-key item
  if (!mod && !shift && /^[1-9]$/.test(key)) {
    return items.find((i) => i.id === 'decide-quick-pick') ?? null;
  }

  for (const item of items) {
    if (!item.matchKey) continue;
    const expectedKey = item.matchKey.key.toLowerCase();
    const expectedMod = Boolean(item.matchKey.mod);
    const expectedShift = Boolean(item.matchKey.shift);
    if (key === expectedKey && mod === expectedMod && shift === expectedShift) {
      return item;
    }
  }
  return null;
}

export function isApplePlatform(platformStr?: string): boolean {
  if (!platformStr) return true;
  return /mac|iphone|ipad|ipod/i.test(platformStr);
}

/**
 * ⌘ on a Mac, Ctrl elsewhere. Taking either on a Mac stole Ctrl+B / Ctrl+P / Ctrl+K / Ctrl+O, which macOS text
 * fields use to move the cursor and delete to the end of the line, so typing them in the composer toggled the
 * sidebar or opened the palette.
 */
export function isPrimaryModifier(e: { metaKey?: boolean; ctrlKey?: boolean }, apple: boolean): boolean {
  return apple ? Boolean(e.metaKey) : Boolean(e.ctrlKey);
}

/** The ⌘/⇧ labels written for a Mac, spelled Ctrl+/Shift+ elsewhere (Windows and Linux showed ⌘K they do not have). */
export function formatShortcutLabel(label: string, apple: boolean): string {
  if (apple) return label;
  return label.replace(/⌘(⇧)?/g, (_m, shift?: string) => (shift ? 'Ctrl+Shift+' : 'Ctrl+')).replace(/⇧/g, 'Shift+');
}

/** True in a browser on macOS/iOS; used to label shortcuts. */
export function onApplePlatform(): boolean {
  return typeof navigator === 'undefined' ? true : isApplePlatform(navigator.platform);
}
