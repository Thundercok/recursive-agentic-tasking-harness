/** The sidebar: one tree of chats. Projects holds the projects, a project its chats, a chat the smaller ones it opened. */

import { agentLine } from './agentLine';
import type { WorkNode } from './workGraph';

export type ChatMark = 'waiting' | 'running' | 'failed' | '';

export interface TreeItem {
  key: string;
  kind: 'projects' | 'project' | 'chat';
  repoId: string;
  label: string;
  /** Its chat; a project of the sample has none. */
  node?: WorkNode;
  /** Set for a past chat, which opens by this key. */
  pastKey?: string;
  inside: TreeItem[];
}

export interface TreeRow {
  item: TreeItem;
  depth: number;
  open: boolean;
  mark: ChatMark;
  /** This many more chats are inside `item`: the row is the button that shows them. */
  more?: number;
}

export interface TreeChat {
  node: WorkNode;
  pastKey?: string;
}

/** Chats of the other apps are listed this long; after that they are only in Archived. */
export const RECENT_MINUTES = 7 * 24 * 60;
export const CHATS_SHOWN = 6;

const waits = (n: WorkNode) => n.status === 'needs_you';

/** Chats in the order they are listed, each with the smaller ones it opened inside it. */
export function chatItems(chats: readonly TreeChat[], pinned: readonly string[] = []): TreeItem[] {
  // During archive refresh the same chat can be returned by both sources.
  // Prefer the live node and ensure every key appears only once in the sidebar.
  const byId = new Map<string, TreeChat>();
  for (const chat of chats) {
    const prev = byId.get(chat.node.id);
    if (!prev || (prev.pastKey && !chat.pastKey)) byId.set(chat.node.id, chat);
  }
  const unique = [...byId.values()];
  const ids = new Set(byId.keys());
  const placed = new Set<string>();
  const item = ({ node, pastKey }: TreeChat): TreeItem => {
    placed.add(node.id);
    // The chats come newest first; the parts of one job read in the order they were given
    const parts = [...unique].reverse().filter((c) => c.node.openedBy === node.id && !placed.has(c.node.id));
    parts.forEach((c) => placed.add(c.node.id));
    return {
      key: `chat:${node.repoId}:${node.id}`,
      kind: 'chat',
      repoId: node.repoId,
      label: agentLine(node),
      node,
      ...(pastKey ? { pastKey } : {}),
      inside: parts.map(item),
    };
  };
  const rank = ({ node }: TreeChat) => (pinned.includes(node.id) ? 0 : waits(node) ? 1 : node.status === 'running' || node.status === 'queued' ? 2 : 3);
  const sorted = [...unique].sort((a, b) => rank(a) - rank(b) || a.node.updatedMinutesAgo - b.node.updatedMinutesAgo);
  const top = sorted.filter((c) => !c.node.openedBy || !ids.has(c.node.openedBy)).map(item);
  // Two chats that each name the other as their opener would be in no list at all
  return [...top, ...sorted.flatMap((c) => (placed.has(c.node.id) ? [] : [item(c)]))];
}

export function chatMark(node?: WorkNode): ChatMark {
  if (!node) return '';
  if (waits(node)) return 'waiting';
  return node.status === 'running' ? 'running' : node.status === 'red' ? 'failed' : '';
}

/** What a folded row says of itself and all that is inside it: the most pressing of them. */
export function markWithInside(item: TreeItem): ChatMark {
  const all = [chatMark(item.node), ...item.inside.map(markWithInside)];
  return (['waiting', 'running', 'failed'] as const).find((m) => all.includes(m)) ?? '';
}

export const opensByItself = (item: TreeItem): boolean =>
  item.kind !== 'chat' || (item.inside.length > 0 && markWithInside(item) === 'waiting');

/** The rows in sight. `flipped`: rows the user folded or unfolded; `showAll`: rows that list all their chats. */
export function treeRows(root: TreeItem, flipped: ReadonlySet<string>, showAll: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const add = (item: TreeItem, depth: number) => {
    const open = item.inside.length > 0 && opensByItself(item) !== flipped.has(item.key);
    rows.push({ item, depth, open, mark: open ? chatMark(item.node) : markWithInside(item) });
    if (!open) return;
    const projects = item.inside.filter((i) => i.kind !== 'chat');
    const chats = item.inside.filter((i) => i.kind === 'chat');
    projects.forEach((i) => add(i, depth + 1));
    const shown = item.kind === 'chat' || showAll.has(item.key) ? chats : chats.slice(0, CHATS_SHOWN);
    shown.forEach((i) => add(i, depth + 1));
    const left = chats.slice(shown.length);
    if (left.length > 0) {
      const rest = markWithInside({ ...item, node: undefined, inside: left });
      rows.push({ item, depth: depth + 1, open: false, mark: rest, more: left.length });
    }
  };
  add(root, 0);
  return rows;
}

/** A folded ancestor remains selected if it contains the actual open chat. */
export function findTreeItem(root: TreeItem, predicate: (item: TreeItem) => boolean): TreeItem | null {
  if (predicate(root)) return root;
  for (const child of root.inside) {
    const match = findTreeItem(child, predicate);
    if (match) return match;
  }
  return null;
}
