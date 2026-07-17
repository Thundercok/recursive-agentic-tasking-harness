export type ComposerContextMode =
  | 'streaming'
  | 'slash-menu'
  | 'slash-command'
  | 'race'
  | 'note'
  | 'translate'
  | 'search'
  | 'agent'
  | 'attachments'
  | 'chat'
  | 'idle';

export interface ComposerShortcutHint {
  keys: string;
  label: string;
}

export interface ComposerShortcutContext {
  mode: ComposerContextMode;
  primaryActionLabel: string;
  primaryShortcut: string;
  hints: ComposerShortcutHint[];
}

export interface ResolveComposerShortcutsInput {
  value: string;
  isStreaming: boolean;
  raceMode: boolean;
  raceLaneCount: number;
  attachmentCount: number;
  slashMenuOpen: boolean;
  selectedSlashTakesArg?: boolean;
  /** One Esc was pressed on a non-empty draft; the next one clears it. */
  escArmed?: boolean;
}

const SLASH_RE = /^\s*\/[a-z]/i;
const RACE_PREFIX_RE = /^\s*\/race\b/i;
const NOTE_PREFIX_RE = /^\s*(?:ghi\s*ch[uú]|note)\s*:/i;
const TRANSLATE_PREFIX_RE = /^\s*(?:d[iị]ch|translate)\s*:/i;
const SEARCH_PREFIX_RE = /^\s*(?:t[iì]m|search)\s*:/i;

export function resolveComposerShortcuts(
  input: ResolveComposerShortcutsInput
): ComposerShortcutContext {
  const ctx = resolveBaseShortcuts(input);
  if (input.escArmed && !input.isStreaming && input.value.length > 0) {
    return {
      ...ctx,
      hints: [{ keys: 'Esc', label: 'again to clear draft' }, ...ctx.hints.filter((h) => h.keys !== 'Esc')],
    };
  }
  return ctx;
}

function resolveBaseShortcuts(input: ResolveComposerShortcutsInput): ComposerShortcutContext {
  const {
    value,
    isStreaming,
    raceMode,
    raceLaneCount,
    attachmentCount,
    slashMenuOpen,
    selectedSlashTakesArg = false,
  } = input;

  if (isStreaming) {
    return {
      mode: 'streaming',
      primaryActionLabel: 'Stop generation',
      primaryShortcut: 'Esc',
      hints: [{ keys: 'Esc', label: 'stop generation' }],
    };
  }

  const trimmed = value.trim();

  if (slashMenuOpen) {
    return {
      mode: 'slash-menu',
      primaryActionLabel: selectedSlashTakesArg ? 'Fill command' : 'Run command',
      primaryShortcut: '↵',
      hints: [
        { keys: '↑↓', label: 'navigate' },
        { keys: 'Tab', label: 'complete' },
        { keys: '↵', label: 'select' },
        { keys: 'Esc', label: 'close' },
      ],
    };
  }

  if (RACE_PREFIX_RE.test(trimmed)) {
    return {
      mode: 'race',
      primaryActionLabel: 'Run race',
      primaryShortcut: '↵',
      hints: [
        { keys: '↵', label: `run ${raceLaneCount}-lane race` },
        { keys: '⇧↵', label: 'newline' },
        { keys: 'Esc Esc', label: 'clear' },
      ],
    };
  }

  if (SLASH_RE.test(trimmed)) {
    return {
      mode: 'slash-command',
      primaryActionLabel: 'Run command',
      primaryShortcut: '↵',
      hints: [
        { keys: '↵', label: 'run command' },
        { keys: 'Esc Esc', label: 'clear' },
      ],
    };
  }

  if (raceMode) {
    if (!trimmed && attachmentCount === 0) {
      return {
        mode: 'race',
        primaryActionLabel: `Run ${raceLaneCount}-lane race`,
        primaryShortcut: '↵',
        hints: [
          { keys: '↵', label: `run ${raceLaneCount}-lane race` },
          { keys: 'Esc', label: 'exit race' },
          { keys: '⇧Tab', label: 'mode' },
        ],
      };
    }
    return {
      mode: 'race',
      primaryActionLabel: `Run ${raceLaneCount}-lane race`,
      primaryShortcut: '↵',
      hints: [
        { keys: '↵', label: `run ${raceLaneCount}-lane race` },
        { keys: '⇧↵', label: 'newline' },
        { keys: '⌘⇧R', label: 'exit race' },
      ],
    };
  }

  if (NOTE_PREFIX_RE.test(trimmed)) {
    return {
      mode: 'note',
      primaryActionLabel: 'Save note',
      primaryShortcut: '↵',
      hints: [
        { keys: '↵', label: 'save note' },
        { keys: '⇧↵', label: 'newline' },
      ],
    };
  }

  if (TRANSLATE_PREFIX_RE.test(trimmed)) {
    return {
      mode: 'translate',
      primaryActionLabel: 'Translate',
      primaryShortcut: '↵',
      hints: [
        { keys: '↵', label: 'translate' },
        { keys: '⇧↵', label: 'newline' },
      ],
    };
  }

  if (SEARCH_PREFIX_RE.test(trimmed)) {
    return {
      mode: 'search',
      primaryActionLabel: 'Search docs',
      primaryShortcut: '↵',
      hints: [
        { keys: '↵', label: 'search docs' },
        { keys: 'Esc Esc', label: 'clear' },
      ],
    };
  }

  if (attachmentCount > 0) {
    return {
      mode: 'attachments',
      primaryActionLabel: trimmed ? 'Send with files' : 'Analyze files',
      primaryShortcut: '↵',
      hints: [
        { keys: '↵', label: trimmed ? 'send with files' : 'analyze files' },
        { keys: '⇧↵', label: 'newline' },
      ],
    };
  }

  if (trimmed.length > 0) {
    return {
      mode: 'chat',
      primaryActionLabel: 'Send',
      primaryShortcut: '↵',
      hints: [
        { keys: '↵', label: 'send' },
        { keys: '⇧↵', label: 'newline' },
        { keys: '⌘⇧R', label: 'race' },
      ],
    };
  }

  return {
    mode: 'idle',
    primaryActionLabel: 'Send',
    primaryShortcut: '↵',
    hints: [
      { keys: '/', label: 'commands' },
      { keys: '⇧Tab', label: 'mode' },
      { keys: '⌘⇧R', label: 'race' },
    ],
  };
}
