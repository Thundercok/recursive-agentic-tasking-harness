import type { WorkNode } from './workGraph';

/** The chat that asks an agent what to clear first: its name, its message, and the names it calls the other chats by. */

const shown = (repoId: string) => (repoId === '_inbox' ? 'Inbox' : repoId === 'Github' ? 'Projects' : repoId);

/** The first line of the message, and so the name of the chat. */
export const untangleTitle = (repoId: string): string => `Untangle ${shown(repoId)}`;

/** This chat is about what waits; it is not one more thing that does. */
export function isUntangleChat(node: Pick<WorkNode, 'title' | 'repoId'>): boolean {
  return node.title === untangleTitle(node.repoId) || node.title === `Next & untangle · ${node.repoId}`;
}

/** What a person and the agent call each chat: its title, with the id only where two have the same title. */
export function chatNames(nodes: ReadonlyMap<string, Pick<WorkNode, 'title'>>): Map<string, string> {
  const count = new Map<string, number>();
  for (const { title } of nodes.values()) count.set(title, (count.get(title) ?? 0) + 1);
  return new Map([...nodes].map(([id, { title }]) => [id, count.get(title) === 1 ? title : `${title} (${id})`]));
}

export function untangleDraft(params: {
  repoId: string;
  waiting: readonly Pick<WorkNode, 'id' | 'title' | 'repoId' | 'needsYouQuestion'>[];
  open: readonly Pick<WorkNode, 'id' | 'title'>[];
  names: ReadonlyMap<string, string>;
}): string {
  const { repoId, waiting, open, names } = params;
  const name = (n: { id: string; title: string }) => `"${names.get(n.id) ?? n.title}"`;
  const waits = new Set(waiting.map((n) => n.id));
  const others = open.filter((n) => !waits.has(n.id));
  return [
    untangleTitle(repoId),
    'What should I clear first, and which chats can be grouped, renamed or put away? Keep it short.',
    waiting.length > 0 &&
      `Waiting on me:\n${waiting
        .map((n) => `- ${name(n)}${n.repoId === repoId ? '' : ` in ${shown(n.repoId)}`}${n.needsYouQuestion ? `: ${n.needsYouQuestion}` : ''}`)
        .join('\n')}`,
    others.length > 0 && `Also open:\n${others.map((n) => `- ${name(n)}`).join('\n')}`,
    'End with the changes you propose as a JSON list in a code block marked rat-graph, with the chats named exactly as above. ' +
      'Each is {"action": "done", "chat": "…"}; reopen, shelve and bin look the same, rename adds "title", group has "title" and "chats".',
  ]
    .filter(Boolean)
    .join('\n\n');
}
