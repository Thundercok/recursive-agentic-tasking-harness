/**
 * The dock's Run button when the box is empty: it shows the one next thing, like Civilization's Next Action.
 * What that thing is comes from the server (rat/desk_next.py). This file only says how it looks and what a click means.
 */

interface NextActionBase {
  /** Names exactly what was shown; the server refuses it once anything changed. */
  key: string;
  repo: string;
  folder: string;
  chatId: string;
  title: string;
}

export type NextAction =
  | (NextActionBase & { kind: 'fix'; prompt: string })
  | (NextActionBase & { kind: 'commit'; files: string[] })
  | (NextActionBase & { kind: 'push'; ahead: number; upstream: string; command: string })
  | (NextActionBase & { kind: 'answer' });

/** Anything unexpected is null: an unsure button stays grey. */
export function parseNextAction(raw: unknown): NextAction | null {
  const outer = raw as { available?: unknown; action?: unknown } | null;
  const a = outer?.available === true ? (outer.action as Record<string, unknown> | null) : null;
  if (!a || typeof a !== 'object') return null;
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const base = {
    key: text(a.key),
    repo: text(a.repo),
    folder: text(a.folder),
    chatId: text(a.chatId),
    title: text(a.title),
  };
  if (!base.key || !base.repo) return null;
  switch (a.kind) {
    case 'fix':
      return base.chatId && text(a.prompt) ? { ...base, kind: 'fix', prompt: text(a.prompt) } : null;
    case 'commit': {
      const files = Array.isArray(a.files) ? a.files.filter((f): f is string => typeof f === 'string') : [];
      return files.length > 0 ? { ...base, kind: 'commit', files } : null;
    }
    case 'push':
      return typeof a.ahead === 'number' && a.ahead > 0 && text(a.command)
        ? { ...base, kind: 'push', ahead: a.ahead, upstream: text(a.upstream), command: text(a.command) }
        : null;
    case 'answer':
      return base.chatId ? { ...base, kind: 'answer' } : null;
    default:
      return null;
  }
}

export interface DockButtonInput {
  draft: string;
  /** A selected step that asks something: its 1/2/0 buttons are on screen. */
  questionNodeId: string | null;
  action: NextAction | null;
  /** The step the action belongs to, when it is on the canvas. */
  targetNodeId: string | null;
  activeRepoId: string;
  selectedIds: readonly string[];
  /** Key of the push the user has been shown the command for. */
  confirmingKey: string | null;
  busy: boolean;
}

export interface DockButton {
  label: string;
  title?: string;
  disabled: boolean;
  /** send: the box's text. go: only move the view. ask: show the push command. do: carry it out. */
  click: 'send' | 'go' | 'ask' | 'do' | 'none';
}

export function describeDockButton(input: DockButtonInput): DockButton {
  const { action, questionNodeId, targetNodeId } = input;
  const draft = input.draft.trim();
  const plain = draft.startsWith('/') ? 'Run CLI' : questionNodeId ? 'Answer' : 'Run';
  if (draft) return { label: plain, disabled: false, click: 'send' };
  if (input.busy) return { label: 'Working…', disabled: true, click: 'none' };
  // With a question open its 1/2/0 buttons are the next thing; "Push" beside a question reads as an answer to it
  // It is about what is on screen: a button that spoke of another repo was read as being about this one
  const picked = input.selectedIds.length === 1 && input.selectedIds[0] === targetNodeId;
  const here = action?.repo === input.activeRepoId && (input.selectedIds.length === 0 || picked);
  if (!action || !here || questionNodeId || (action.kind === 'answer' && !targetNodeId)) {
    return { label: plain, disabled: true, click: 'none' };
  }

  const elsewhere = targetNodeId !== null && !picked;
  if (action.kind === 'push' && !elsewhere && input.confirmingKey === action.key) {
    return {
      label: `Run ${action.command}?`,
      title: `${action.command} → ${action.upstream} (${action.folder}). Esc to cancel.`,
      disabled: false,
      click: 'do',
    };
  }
  const say = {
    fix: () => ({ label: 'Fix the red check', title: `Sends the failed check to the agent of "${action.title}" (uses a turn)` }),
    commit: () => {
      const files = action.kind === 'commit' ? action.files : [];
      return { label: `Commit ${files.length} ${files.length === 1 ? 'file' : 'files'}`, title: files.join('\n') };
    },
    push: () => {
      const ahead = action.kind === 'push' ? action.ahead : 0;
      return { label: `Push ${ahead} ${ahead === 1 ? 'commit' : 'commits'}`, title: `${action.folder}: shows the command first, a second click runs it` };
    },
    answer: () => ({ label: `Answer: ${action.title}`, title: action.title }),
  }[action.kind]();
  return {
    label: `${elsewhere ? '→ ' : ''}${say.label}`,
    title: say.title,
    disabled: false,
    click: elsewhere || action.kind === 'answer' ? 'go' : action.kind === 'push' ? 'ask' : 'do',
  };
}
