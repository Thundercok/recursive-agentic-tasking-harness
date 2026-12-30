import { chatNames } from './untangle';
import type { WorkNode } from './workGraph';

/** Structured graph actions an agent can propose inside a ```rat-graph fenced block in chat. */

export type GraphChatAction =
  | { action: 'group'; title: string; nodeIds: string[] }
  | { action: 'rename'; nodeId: string; title: string }
  | { action: 'done'; nodeId: string }
  | { action: 'reopen'; nodeId: string }
  | { action: 'shelve'; nodeId: string }
  | { action: 'bin'; nodeId: string };

const BLOCK_RE = /```rat-graph\s*\n([\s\S]*?)```/gi;

/** Extract valid, safe graph actions from a model reply. A chat is given by its name or its id. Returns [] if none or malformed. */
export function parseGraphChatActions(markdown: string): GraphChatAction[] {
  const out: GraphChatAction[] = [];
  let match: RegExpExecArray | null;
  BLOCK_RE.lastIndex = 0;
  while ((match = BLOCK_RE.exec(markdown)) !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1].trim());
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    for (const raw of parsed) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const kind = typeof r.action === 'string' ? r.action : '';
      const chat = r.chat ?? r.nodeId;
      const chats = r.chats ?? r.nodeIds;
      if (kind === 'group' && typeof r.title === 'string' && r.title.trim() && Array.isArray(chats)) {
        const nodeIds = chats.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        if (nodeIds.length > 0) out.push({ action: 'group', title: r.title.trim(), nodeIds });
      } else if (kind === 'rename' && typeof chat === 'string' && typeof r.title === 'string' && r.title.trim()) {
        out.push({ action: 'rename', nodeId: chat, title: r.title.trim() });
      } else if ((kind === 'done' || kind === 'reopen' || kind === 'shelve' || kind === 'bin') && typeof chat === 'string') {
        out.push({ action: kind, nodeId: chat });
      }
    }
  }
  return out;
}

/** The reply without its action block: the card below it says the same in words. */
export function withoutGraphBlocks(markdown: string): string {
  return markdown.replace(BLOCK_RE, '').trim();
}

/** The actions that still change something, among the steps the user can see, each with the id of its chat. */
export function openGraphActions(
  actions: readonly GraphChatAction[],
  nodes: ReadonlyMap<string, Pick<WorkNode, 'title' | 'status'>>,
  shelved: ReadonlySet<string> = new Set()
): GraphChatAction[] {
  const out: GraphChatAction[] = [];
  const byName = new Map([...chatNames(nodes)].map(([id, name]) => [name, id]));
  const idOf = (chat: string) => (nodes.has(chat) ? chat : byName.get(chat) ?? chat);
  for (const proposed of actions) {
    const a = proposed.action === 'group' ? proposed : { ...proposed, nodeId: idOf(proposed.nodeId) };
    if (a.action === 'group') {
      const nodeIds = a.nodeIds.map(idOf).filter((id) => nodes.has(id));
      if (nodeIds.length > 0) out.push({ ...a, nodeIds });
      continue;
    }
    const node = nodes.get(a.nodeId);
    if (!node) continue;
    if (a.action === 'done' && (node.status === 'done' || node.status === 'proven')) continue;
    if (a.action === 'rename' && node.title === a.title) continue;
    if (a.action === 'shelve' && shelved.has(a.nodeId)) continue;
    out.push(a);
  }
  return out;
}

/** One line per action, with the steps' names. */
export function summarizeGraphAction(a: GraphChatAction, nodes?: ReadonlyMap<string, Pick<WorkNode, 'title'>>): string {
  if (a.action === 'group') return `Group ${a.nodeIds.length} → "${a.title}"`;
  const title = nodes?.get(a.nodeId)?.title;
  const name = title ? ` "${title}"` : '';
  switch (a.action) {
    case 'rename':
      return `Rename${name} → "${a.title}"`;
    case 'done':
      return `Mark${name} done`;
    case 'reopen':
      return `Reopen${name}`;
    case 'shelve':
      return `Shelve${name}`;
    case 'bin':
      return `Bin${name}`;
  }
}
