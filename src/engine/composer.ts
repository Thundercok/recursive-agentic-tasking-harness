import { describeDockButton, type DockButton, type DockButtonInput } from './nextAction';

export interface DockAttachmentItem {
  path: string;
  name: string;
  preview?: string;
}

interface Uploads {
  files: DockAttachmentItem[];
  pending: number;
}

type UploadEvent =
  | { key: string; type: 'start' | 'finish' | 'clear' }
  | { key: string; type: 'add'; file: DockAttachmentItem }
  | { key: string; type: 'remove'; index: number };

// An upload can finish after a project switch, or overlap another paste.
export function updateUploads(state: Map<string, Uploads>, event: UploadEvent) {
  const next = new Map(state);
  let { files, pending } = state.get(event.key) ?? { files: [], pending: 0 };
  switch (event.type) {
    case 'start': pending++; break;
    case 'finish': pending = Math.max(0, pending - 1); break;
    case 'add': files = [...files, event.file]; break;
    case 'remove': files = files.filter((_, i) => i !== event.index); break;
    case 'clear': files = []; break;
  }
  if (files.length || pending) next.set(event.key, { files, pending });
  else next.delete(event.key);
  return next;
}

export function composerKey(repo: string, replyId: string | undefined, parents: readonly string[]) {
  if (replyId) return replyId;
  return parents.length ? JSON.stringify([repo, ...parents]) : repo;
}

export function composerButton(input: DockButtonInput & {
  replying: boolean;
  toHome: boolean;
  attached: boolean;
  uploading: boolean;
  reachable: boolean;
  live: boolean;
  running: boolean;
}): DockButton {
  const { draft, attached, replying, toHome, action } = input;
  const blocked = (label: string, title?: string): DockButton => ({ label, title, disabled: true, click: 'none' });
  if (input.uploading) return blocked('Attaching…');
  if (!input.live) {
    return blocked(
      'Sample only',
      'These projects are a sample. Nothing is sent, and RAT does not save a chat.'
    );
  }
  if (!input.reachable) return blocked('Offline');
  const command = !attached && draft.trim().startsWith('/');
  if (command) return { label: 'Run CLI', disabled: false, click: 'send' };
  if (input.running && (replying || toHome || input.questionNodeId)) {
    return draft.trim() || attached ? { label: 'Queue next', disabled: false, click: 'send' } : blocked('Running');
  }
  const label = input.questionNodeId ? 'Answer' : replying || toHome ? 'Send' : 'Run task';
  if (draft.trim() || attached) return { label, disabled: false, click: 'send' };
  if (replying || (action?.chatId && action.chatId !== input.targetNodeId)) return blocked(label);
  const button = describeDockButton(input);
  return button.click === 'none' && !input.busy ? blocked(label) : button;
}
