/**
 * Pure orbital layout for the project's CHATS (zero folders, zero config files).
 * - The giant warm semicircle on the RIGHT shows the project + live chat summary.
 * - Active chats (`running`, `queued`, `needs_you`, `red`) orbit nearest to the Core.
 * - Recent chats orbit on the middle arc; older/past chats on the outer arc.
 * - Child/sub-chats (`openedBy` / `parentIds`) orbit around their parent chat as moons with curved tethers!
 * - Clicking any planet opens that chat directly.
 */
import { shortLines } from './hexMap';
import type { WorkNode } from './workGraph';

export type ChatOrbTone = 'live' | 'attn' | 'bad' | 'done' | 'calm';

export interface ChatOrbitInput {
  node: WorkNode;
  pastKey?: string;
}

export interface ChatPlanet {
  node: WorkNode;
  pastKey?: string;
  title: string;
  tone: ChatOrbTone;
  statusText: string;
  ring: 'active' | 'recent' | 'earlier' | 'moon';
  parentChatId: string | null;
  fileCount: number;
  round: number;
  loop: Array<'ok' | 'bad' | 'now'>;
  x: number;
  y: number;
  r: number;
  orbitRadius: number;
  labelLines: string[];
}

export interface ChatOrbitLink {
  id: string;
  fromId: string;
  toId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  kind: 'parent' | 'file';
}

export interface ChatOrbitLayout {
  width: number;
  height: number;
  core: { cx: number; cy: number; r: number; edgeX: number; titleLines: string[]; statsLine: string };
  arcs: Array<{ id: string; radius: number; kind: 'active' | 'recent' | 'earlier' }>;
  planets: ChatPlanet[];
  links: ChatOrbitLink[];
  counts: { total: number; running: number; needsYou: number; done: number };
}

export interface ChatOrbitRoom {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const cleanTitle = (t: string): string => t.replace(/^\[[^\]]+\]\s+(?=\S)/, '').trim() || 'Untitled chat';

export function chatOrbTone(n: WorkNode): ChatOrbTone {
  if (n.status === 'running' || n.status === 'queued') return 'live';
  if (n.status === 'red') return 'bad';
  if (n.status === 'needs_you') return 'attn';
  if (n.status === 'done' || n.status === 'proven') return 'done';
  return 'calm';
}

function loopInfo(n: WorkNode): { loop: Array<'ok' | 'bad' | 'now'>; round: number } {
  const path = n.loopPath ?? [];
  const rounds: string[][] = [[]];
  for (const step of path) {
    if (step === 'fix' || step === 'continue' || step === 'stronger') rounds.push([]);
    rounds[rounds.length - 1].push(step);
  }
  const last = rounds[rounds.length - 1];
  const loop: Array<'ok' | 'bad' | 'now'> = last.length > 0 ? last.map(() => 'ok') : ['ok'];
  if (n.status === 'running' || n.status === 'queued') loop[loop.length - 1] = 'now';
  if (n.status === 'red') loop[loop.length - 1] = 'bad';
  return { loop, round: rounds.length };
}

function statusLabel(n: WorkNode, round: number): string {
  const prefix = round > 1 ? `round ${round} · ` : '';
  if (n.status === 'running') return `${prefix}running`;
  if (n.status === 'queued') return `${prefix}queued`;
  if (n.status === 'needs_you') return 'needs you';
  if (n.status === 'red') return `${prefix}failed`;
  if (n.status === 'done' || n.status === 'proven') return 'done';
  return 'pinned';
}

const arcLeftX = (cx: number, cy: number, r: number, y: number): number => {
  const dy = y - cy;
  return cx - Math.sqrt(Math.max(0, r * r - dy * dy));
};

function spreadY(count: number, minY: number, maxY: number): number[] {
  if (count <= 0) return [];
  const span = Math.max(0, maxY - minY);
  const center = (minY + maxY) / 2;
  if (count === 1) return [center];
  const desired = count === 2 ? Math.min(260, span * 0.56) : count === 3 ? Math.min(185, span * 0.42) : span / (count - 0.15);
  const total = Math.min(span, desired * (count - 1));
  const start = center - total / 2;
  const step = total / (count - 1);
  return Array.from({ length: count }, (_, i) => start + i * step);
}

export function computeChatOrbitLayout(
  project: string,
  chats: readonly ChatOrbitInput[],
  width: number,
  height: number,
  room: ChatOrbitRoom
): ChatOrbitLayout {
  const W = Math.max(640, width);
  const H = Math.max(460, height);
  const safeTop = Math.max(76, room.top + 48);
  const safeBottom = Math.min(H - 72, H - room.bottom - 56);
  const safeLeft = Math.max(96, room.left + 84);
  const midY = (safeTop + safeBottom) / 2;

  const coreR = Math.min(460, Math.max(300, H * 0.56));
  const coreVisible = Math.min(240, Math.max(180, W * 0.185));
  const coreCx = W - room.right + coreR - coreVisible;
  const coreCy = midY;
  const edgeX = coreCx - coreR;

  let running = 0;
  let needsYou = 0;
  let done = 0;
  for (const { node } of chats) {
    if (node.status === 'running' || node.status === 'queued') running++;
    else if (node.status === 'needs_you' || node.status === 'red') needsYou++;
    else if (node.status === 'done' || node.status === 'proven') done++;
  }
  const bits: string[] = [];
  if (running > 0) bits.push(`${running} running`);
  if (needsYou > 0) bits.push(`${needsYou} needs you`);
  if (done > 0) bits.push(`${done} done`);
  const statsLine = chats.length === 0 ? 'No chats yet' : `${chats.length} chat${chats.length === 1 ? '' : 's'}${bits.length ? ` · ${bits.join(' · ')}` : ''}`;

  const core = {
    cx: coreCx,
    cy: coreCy,
    r: coreR,
    edgeX,
    titleLines: shortLines(project.replace(/-/g, ' '), 13, 3),
    statsLine,
  };

  if (chats.length === 0) {
    return { width: W, height: H, core, arcs: [], planets: [], links: [], counts: { total: 0, running, needsYou, done } };
  }

  // Group child/sub-chats under their parent chat so only root chats sit on main arcs
  const ids = new Set(chats.map((c) => c.node.id));
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, ChatOrbitInput[]>();
  for (const c of chats) {
    const pid = [c.node.openedBy, ...c.node.parentIds].find((id) => id && ids.has(id) && id !== c.node.id);
    if (pid) {
      parentOf.set(c.node.id, pid);
      const arr = childrenOf.get(pid) ?? [];
      arr.push(c);
      childrenOf.set(pid, arr);
    }
  }

  const rootChats = chats.filter((c) => !parentOf.has(c.node.id));
  const rank = (c: ChatOrbitInput) => {
    const t = chatOrbTone(c.node);
    return t === 'live' ? 0 : t === 'attn' || t === 'bad' ? 1 : 2;
  };
  const sortChats = (list: ChatOrbitInput[]) =>
    [...list].sort((a, b) => rank(a) - rank(b) || a.node.updatedMinutesAgo - b.node.updatedMinutesAgo || a.node.id.localeCompare(b.node.id));

  const active = sortChats(rootChats.filter((c) => rank(c) <= 1));
  const rest = sortChats(rootChats.filter((c) => rank(c) > 1));
  const recent = rest.filter((c) => !c.pastKey && c.node.updatedMinutesAgo < 24 * 60).slice(0, 6);
  const recentIds = new Set(recent.map((c) => c.node.id));
  const earlier = rest.filter((c) => !recentIds.has(c.node.id)).slice(0, 8);

  // If everything is in one bucket (e.g. only active or only recent), still give clean generous arcs
  const buckets: Array<{ kind: 'active' | 'recent' | 'earlier'; items: ChatOrbitInput[] }> = [];
  if (active.length > 0) buckets.push({ kind: 'active', items: active });
  if (recent.length > 0) buckets.push({ kind: 'recent', items: recent });
  if (earlier.length > 0) buckets.push({ kind: 'earlier', items: earlier });

  const rightStart = edgeX - Math.max(105, Math.min(165, (edgeX - safeLeft) * 0.2));
  const leftEnd = safeLeft + 24;
  const spanX = Math.max(240, rightStart - leftEnd);

  const arcs: ChatOrbitLayout['arcs'] = [];
  const planets: ChatPlanet[] = [];

  const buildPlanet = (
    c: ChatOrbitInput,
    x: number,
    y: number,
    ring: ChatPlanet['ring'],
    orbitRadius: number
  ): ChatPlanet => {
    const tone = chatOrbTone(c.node);
    const { loop, round } = loopInfo(c.node);
    const fileCount = (c.node.files ?? []).length;
    const baseR =
      ring === 'moon'
        ? 11
        : tone === 'live'
          ? 24
          : tone === 'attn' || tone === 'bad'
            ? 22
            : 16;
    const r = Math.min(28, baseR + Math.min(4, Math.sqrt(fileCount) * 1.4));
    const title = cleanTitle(c.node.title);
    const labelLines = shortLines(title, 22, 2);
    return {
      node: c.node,
      pastKey: c.pastKey,
      title,
      tone,
      statusText: statusLabel(c.node, round),
      ring,
      parentChatId: parentOf.get(c.node.id) ?? null,
      fileCount,
      round,
      loop,
      x,
      y,
      r,
      orbitRadius,
      labelLines,
    };
  };

  const nArcs = buckets.length;
  buckets.forEach((b, bi) => {
    const frac = nArcs === 1 ? 0.34 : bi / Math.max(1, nArcs - 1);
    const targetX = rightStart - spanX * (0.04 + frac * 0.88);
    const radius = Math.max(coreR + 100 + bi * 36, coreCx - targetX);
    arcs.push({ id: `chat-arc-${b.kind}`, radius, kind: b.kind });

    const ys = spreadY(b.items.length, safeTop + 28, safeBottom - 44);
    b.items.forEach((c, i) => {
      const y = ys[i];
      const x = arcLeftX(coreCx, coreCy, radius, y);
      const p = buildPlanet(c, x, y, b.kind, radius);
      planets.push(p);

      // Orbit child/sub-chats cleanly around their parent chat as moons!
      const kids = childrenOf.get(c.node.id) ?? [];
      const moonR = Math.max(68, p.r + 54);
      kids.slice(0, 6).forEach((kid, ki) => {
        const a = Math.PI * 0.72 + (ki * Math.PI * 0.9) / Math.max(1, Math.min(6, kids.length) - (kids.length === 1 ? 0 : 1));
        const mx = Math.max(safeLeft - 24, Math.min(edgeX - 48, x + moonR * Math.cos(a)));
        const my = Math.max(safeTop, Math.min(safeBottom - 20, y + moonR * Math.sin(a)));
        planets.push(buildPlanet(kid, mx, my, 'moon', moonR));
      });
    });
  });

  // Links between chats: parent -> sub-chat and shared touched files
  const byId = new Map(planets.map((p) => [p.node.id, p]));
  const linkKeys = new Set<string>();
  const links: ChatOrbitLink[] = [];
  const addLink = (fromId: string, toId: string, kind: ChatOrbitLink['kind']) => {
    if (fromId === toId) return;
    const key = kind === 'parent' ? `p:${fromId}->${toId}` : `f:${fromId < toId ? `${fromId}|${toId}` : `${toId}|${fromId}`}`;
    if (linkKeys.has(key)) return;
    const a = byId.get(fromId);
    const b = byId.get(toId);
    if (!a || !b) return;
    linkKeys.add(key);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const bend = Math.min(38, Math.max(10, dist * 0.14)) * (fromId < toId ? 1 : -1);
    links.push({
      id: key,
      fromId,
      toId,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      cx: (a.x + b.x) / 2 - (dy / dist) * bend,
      cy: (a.y + b.y) / 2 + (dx / dist) * bend,
      kind,
    });
  };

  for (const p of planets) {
    if (p.parentChatId) addLink(p.parentChatId, p.node.id, 'parent');
  }
  const owners = new Map<string, string[]>();
  for (const p of planets) {
    for (const f of p.node.files ?? []) {
      if (!f.path) continue;
      const arr = owners.get(f.path) ?? [];
      arr.push(p.node.id);
      owners.set(f.path, arr);
    }
  }
  for (const group of owners.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) addLink(group[i], group[j], 'file');
    }
  }

  return {
    width: W,
    height: H,
    core,
    arcs,
    planets,
    links,
    counts: { total: chats.length, running, needsYou, done },
  };
}
