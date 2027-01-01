/**
 * Platform-aware keyboard shortcut formatting and global workspace shortcut resolver.
 * Ensures shortcuts never conflict with IME composition or native text editing.
 */

export function onApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const raw = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(raw);
}

export function formatShortcutLabel(label: string, apple = onApplePlatform()): string {
  if (apple) return label;
  return label
    .replace(/⌘⇧/g, 'Ctrl+Shift+')
    .replace(/⌘/g, 'Ctrl+')
    .replace(/⇧/g, 'Shift+')
    .replace(/⌥/g, 'Alt+');
}

/** Keycaps for a shortcut row: Mac keeps ⌘/⇧/⌥, other platforms show Ctrl/Shift/Alt. */
export function shortcutKeysForDisplay(keys: readonly string[], apple = onApplePlatform()): string[] {
  if (apple) return [...keys];
  return keys.map((key) => (key === '⌘' ? 'Ctrl' : key === '⇧' ? 'Shift' : key === '⌥' ? 'Alt' : key));
}

export function isPrimaryModifier(
  e: { metaKey?: boolean; ctrlKey?: boolean },
  apple = onApplePlatform()
): boolean {
  return apple ? Boolean(e.metaKey) : Boolean(e.ctrlKey);
}

export type WorkspaceShortcutAction =
  | 'quick_jump'
  | 'view_chats'
  | 'view_files'
  | 'view_list'
  | 'view_inbox'
  | 'shortcuts_help'
  | 'escape';

export interface ShortcutKeyLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
}

export function resolveGlobalShortcut(
  e: ShortcutKeyLike,
  opts: { inTextInput?: boolean } = {}
): WorkspaceShortcutAction | null {
  if (e.isComposing) return null;
  const mod = Boolean(e.metaKey || e.ctrlKey);
  const key = e.key;

  if (key === 'Escape') {
    return 'escape';
  }

  if (mod && !e.altKey) {
    const lower = key.toLowerCase();
    if (!e.shiftKey && lower === 'k') return 'quick_jump';
    if (!e.shiftKey && key === '1') return 'view_chats';
    if (!e.shiftKey && key === '2') return 'view_files';
    if (!e.shiftKey && key === '3') return 'view_inbox';
    if (!e.shiftKey && key === '4') return 'view_list';
    if (key === '/' || key === '?') return 'shortcuts_help';
  }

  // Plain '?' outside text inputs also opens shortcuts help
  if (!mod && !e.altKey && !opts.inTextInput && key === '?') {
    return 'shortcuts_help';
  }

  return null;
}

export interface ShortcutReferenceRow {
  keys: string[];
  label: string;
  group: 'Navigation' | 'Workspace' | 'Composer';
}

export const WORKSPACE_SHORTCUT_LIST: readonly ShortcutReferenceRow[] = [
  { group: 'Navigation', keys: ['⌘', 'K'], label: 'Quick jump across chats, files, docs & commands' },
  { group: 'Navigation', keys: ['⌘', '1'], label: 'Switch to Graph view' },
  { group: 'Navigation', keys: ['⌘', '2'], label: 'Switch to Files view' },
  { group: 'Navigation', keys: ['⌘', '3'], label: 'Switch to Inbox' },
  { group: 'Navigation', keys: ['⌘', '4'], label: 'Switch to List view' },
  { group: 'Navigation', keys: ['⌘', 'B'], label: 'Hide or show the sidebar' },
  { group: 'Navigation', keys: ['Alt', ']'], label: 'Jump to next chat needing your answer' },
  { group: 'Navigation', keys: ['Alt', '['], label: 'Jump to previous chat needing your answer' },
  { group: 'Workspace', keys: ['⌘', '/'], label: 'Open keyboard shortcuts guide' },
  { group: 'Workspace', keys: ['Esc'], label: 'Close Artifact Viewer, popover, or split pane' },
  { group: 'Workspace', keys: ['⌘', 'Z'], label: 'Undo the last change to the graph' },
  { group: 'Workspace', keys: ['⌘', 'Shift', 'Z'], label: 'Redo the change you undid' },
  { group: 'Workspace', keys: ['0–9'], label: 'Answer the selected chat that needs you with that choice' },
  { group: 'Workspace', keys: ['Delete'], label: 'Move the selected chat to the Trash (asks first)' },
  { group: 'Workspace', keys: ['Alt', 'N'], label: 'Untangle the graph' },
  { group: 'Composer', keys: ['@'], label: 'Mention repo files, attached .docx/.pdf docs, or chats' },
  { group: 'Composer', keys: ['/'], label: 'Run slash commands (/plan, /build, /architect, /merge)' },
];
