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

/** A saved message's place in its whole chat: "<chat>-u-12" and "<chat>-a-12" are turn 12. null for other ids. */
export function turnOf(id: string): number | null {
  const m = /-[ua]-(\d+)$/.exec(id);
  return m ? Number(m[1]) : null;
}

/** The older turns already shown that a page starting at turn `first` does not hold, oldest first. */
function olderThan(messages: readonly RawLogEntry[], first: number): RawLogEntry[] {
  return messages.filter((m) => {
    const n = turnOf(m.id);
    return n !== null && n < first;
  });
}

/**
 * The last page of a chat read again, with the older pages the user opened kept in front of it. `prevCount` and
 * `count` are the whole chat's turns: when the chat got shorter (an undo, a trim), what was shown is dropped.
 */
export function withOlderPages(
  prev: { messages: readonly RawLogEntry[]; firstTurn?: number | null; turnCount?: number | null } | undefined,
  page: { messages: readonly RawLogEntry[]; firstTurn?: number | null; turnCount?: number | null }
): { messages: readonly RawLogEntry[]; firstTurn: number | null } {
  const pageFirst = page.firstTurn ?? null;
  const prevFirst = prev?.firstTurn ?? null;
  const shrank = (page.turnCount ?? 0) < (prev?.turnCount ?? 0);
  if (!prev || pageFirst === null || prevFirst === null || prevFirst >= pageFirst || shrank) {
    return { messages: page.messages, firstTurn: pageFirst };
  }
  return { messages: [...olderThan(prev.messages, pageFirst), ...page.messages], firstTurn: prevFirst };
}

/** An older page put in front of what is shown (`first` is where that starts). */
export function prependOlderPage(
  shown: readonly RawLogEntry[],
  first: number,
  older: readonly RawLogEntry[]
): readonly RawLogEntry[] {
  return [...olderThan(older, first), ...shown];
}

/** The "older turns" button's words: how many are not shown yet, and how many one press shows. */
export function olderTurnsLabel(olderTurns: number, loading: boolean, pageSize = 40): string {
  if (loading) return 'Loading older turns…';
  return `${olderTurns.toLocaleString()} older ${olderTurns === 1 ? 'turn' : 'turns'} · show ${Math.min(pageSize, olderTurns)} more`;
}
