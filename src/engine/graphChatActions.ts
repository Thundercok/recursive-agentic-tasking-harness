/** Structured graph actions an agent can propose inside a ```rat-graph fenced block in chat. */

export type GraphChatAction =
  | { action: 'group'; title: string; nodeIds: string[] }
  | { action: 'rename'; nodeId: string; title: string }
  | { action: 'done'; nodeId: string }
  | { action: 'reopen'; nodeId: string }
  | { action: 'shelve'; nodeId: string }
  | { action: 'bin'; nodeId: string };

const BLOCK_RE = /```rat-graph\s*\n([\s\S]*?)```/gi;

/** Extract valid, safe graph actions from a model reply. Returns [] if none or malformed. */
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
      if (kind === 'group' && typeof r.title === 'string' && r.title.trim() && Array.isArray(r.nodeIds)) {
        const nodeIds = r.nodeIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        if (nodeIds.length > 0) out.push({ action: 'group', title: r.title.trim(), nodeIds });
      } else if (kind === 'rename' && typeof r.nodeId === 'string' && typeof r.title === 'string' && r.title.trim()) {
        out.push({ action: 'rename', nodeId: r.nodeId, title: r.title.trim() });
      } else if ((kind === 'done' || kind === 'reopen' || kind === 'shelve' || kind === 'bin') && typeof r.nodeId === 'string') {
        out.push({ action: kind, nodeId: r.nodeId });
      }
    }
  }
  return out;
}

/** Human-readable one-line summary for a proposed graph action. */
export function summarizeGraphAction(a: GraphChatAction): string {
  switch (a.action) {
    case 'group':
      return `Group ${a.nodeIds.length} → "${a.title}"`;
    case 'rename':
      return `Rename → "${a.title}"`;
    case 'done':
      return `Mark done`;
    case 'reopen':
      return `Reopen`;
    case 'shelve':
      return `Shelve`;
    case 'bin':
      return `Bin`;
  }
}
