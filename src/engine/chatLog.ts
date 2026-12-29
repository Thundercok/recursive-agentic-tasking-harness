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

/** The copies that are gone since last time: their turns are saved, so those chats have to be read again. */
export function endedCopies(
  before: ReadonlyMap<string, readonly RawLogEntry[]>,
  now: ReadonlyMap<string, readonly RawLogEntry[]>
): Array<[string, readonly RawLogEntry[]]> {
  return [...before].filter(([id]) => !now.has(id));
}
