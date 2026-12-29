/** The sidebar: one tree of chats. Projects holds the projects, a project its chats, a chat the smaller ones it opened. */

import type { ChatOrbitInput } from './chatOrbitLayout';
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
  const ids = new Set(chats.map((c) => c.node.id));
  const placed = new Set<string>();
  const item = ({ node, pastKey }: TreeChat): TreeItem => {
    placed.add(node.id);
    // The chats come newest first; the parts of one job read in the order they were given
    const parts = [...chats].reverse().filter((c) => c.node.openedBy === node.id && !placed.has(c.node.id));
    parts.forEach((c) => placed.add(c.node.id));
    return {
      key: `chat:${node.repoId}:${node.id}`,
      kind: 'chat',
      repoId: node.repoId,
      label: node.title,
      node,
      ...(pastKey ? { pastKey } : {}),
      inside: parts.map(item),
    };
  };
  const rank = ({ node }: TreeChat) => (pinned.includes(node.id) ? 0 : waits(node) ? 1 : 2);
  const sorted = [...chats].sort((a, b) => rank(a) - rank(b) || a.node.updatedMinutesAgo - b.node.updatedMinutesAgo);
  const top = sorted.filter((c) => !c.node.openedBy || !ids.has(c.node.openedBy)).map(item);
  // Two chats that each name the other as their opener would be in no list at all
  return [...top, ...sorted.flatMap((c) => (placed.has(c.node.id) ? [] : [item(c)]))];
}

function ownMark(node?: WorkNode): ChatMark {
  if (!node) return '';
  if (waits(node)) return 'waiting';
  return node.status === 'running' ? 'running' : node.status === 'red' ? 'failed' : '';
}

/** What a folded row says of itself and all that is inside it: the most pressing of them. */
function markWithInside(item: TreeItem): ChatMark {
  const all = [ownMark(item.node), ...item.inside.map(markWithInside)];
  return (['waiting', 'running', 'failed'] as const).find((m) => all.includes(m)) ?? '';
}

export const opensByItself = (item: TreeItem): boolean => item.kind !== 'chat';

/** The rows in sight. `flipped`: rows the user folded or unfolded; `showAll`: rows that list all their chats. */
export function treeRows(root: TreeItem, flipped: ReadonlySet<string>, showAll: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const add = (item: TreeItem, depth: number) => {
    const open = item.inside.length > 0 && opensByItself(item) !== flipped.has(item.key);
    rows.push({ item, depth, open, mark: open ? ownMark(item.node) : markWithInside(item) });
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

const MOONS = 2; // more, and their names lie over each other
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const everyChat = (item: TreeItem): TreeItem[] => item.inside.flatMap((i) => [i, ...everyChat(i)]);

/** Projects as the planet map draws a project: each project a planet, its most pressing chats the moons around it. */
export function projectsSky(root: TreeItem): { chats: ChatOrbitInput[]; about: string; items: Map<string, TreeItem> } {
  const items = new Map<string, TreeItem>();
  const pressing: ChatMark[] = ['waiting', 'running', 'failed', ''];
  const status = { waiting: 'needs_you', running: 'running', failed: 'red', '': 'done' } as const;
  // Files are named from the top of their own project: two projects that both changed README.md share nothing
  const body = (item: TreeItem, more: Partial<WorkNode>): WorkNode => ({
    ...item.node!, parentIds: [], openedBy: undefined, files: [], sharedFile: undefined, ...more,
  });
  const chats = root.inside.flatMap((item): ChatOrbitInput[] => {
    if (!item.node) return [];
    items.set(item.node.id, item);
    if (item.kind === 'chat') return [{ node: body(item, {}), ...(item.pastKey ? { pastKey: item.pastKey } : {}) }];
    const inside = everyChat(item);
    const marks = [item.node, ...inside.map((i) => i.node)].map(ownMark);
    const n = (mark: ChatMark) => marks.filter((m) => m === mark).length;
    const says = n('waiting') > 0 ? 'needs you' : n('running') > 0 ? `${n('running')} running` : inside.length > 0 ? count(inside.length, 'chat') : 'no chats yet';
    const ages = [...(inside.length > 0 ? [] : [item.node]), ...inside.flatMap((i) => (i.node ? [i.node] : []))].map((c) => c.updatedMinutesAgo);
    const planet = body(item, {
      title: item.label, summary: `${count(inside.length, 'chat')} inside.`, status: status[markWithInside(item)], untouched: inside.length === 0 && item.node.untouched, updatedMinutesAgo: Math.min(...ages), loopPath: [], rawLog: [],
    });
    const moons = [...item.inside]
      .sort((a, b) => pressing.indexOf(markWithInside(a)) - pressing.indexOf(markWithInside(b)))
      .slice(0, MOONS);
    return [
      { node: planet, says },
      ...moons.flatMap((m): ChatOrbitInput[] => {
        if (!m.node) return [];
        items.set(m.node.id, m);
        return [{ node: body(m, { openedBy: planet.id, parentIds: [planet.id] }), ...(m.pastKey ? { pastKey: m.pastKey } : {}) }];
      }),
    ];
  });
  const projects = root.inside.filter((i) => i.kind === 'project').length;
  return { chats, about: `${count(projects, 'project')} · ${count(everyChat(root).length - projects, 'chat')}`, items };
}
