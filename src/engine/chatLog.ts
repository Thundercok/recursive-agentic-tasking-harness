import type { RawLogEntry, WorkNode } from './workGraph';

/**
 * What an open chat shows: what RAT saved, then the turn that is under way. The desk's own copy of that turn holds only
 * the turn itself, so shown alone it hid the whole chat, and with it gone the answer was hidden until the next reload.
 *
 * `kept` is that copy after the turn ended, for the moment until RAT's saved chat has been read again.
 */
export function chatMessages(
  node: Pick<WorkNode, 'rawLog' | 'logIsCopy'>,
  saved: readonly RawLogEntry[],
  kept: readonly RawLogEntry[] = []
): readonly RawLogEntry[] {
  const log = node.rawLog ?? [];
  if (node.logIsCopy) return [...saved, ...log];
  return [...(saved.length > 0 ? saved : log), ...kept];
}

/** What the user typed. The desk puts in front what the reader knows: the repo, and what the steps before it did. */
export function ownWords(message: string, repoId: string): string {
  const tag = `[${repoId}] `;
  const typed = /^(?:Inherited context|Merged branch context) \([^\n]*\):\n[\s\S]*?\n\nNext step:\n([\s\S]*)$/.exec(message);
  if (typed) return typed[1];
  return message.startsWith(tag) ? message.slice(tag.length) : message;
}

/** The copies that are gone since last time: their turns are saved, so those chats have to be read again. */
export function endedCopies(
  before: ReadonlyMap<string, readonly RawLogEntry[]>,
  now: ReadonlyMap<string, readonly RawLogEntry[]>
): Array<[string, readonly RawLogEntry[]]> {
  return [...before].filter(([id]) => !now.has(id));
}
