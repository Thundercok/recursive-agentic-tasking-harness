/**
 * Pure layout for the project's CHATS (zero folders, zero config files).
 * - Three regions: RECENT on the left, RUNNING in the centre, WAITING on the right.
 * - Done and past chats sit in RECENT as smaller spheres; running chats sit in RUNNING;
 *   needs-you, failed, and queued chats sit toward WAITING.
 * - Parent and shared-file links stay as curved tethers between the related chats.
 * - Full all-pairs collision relaxation across planets and label boxes.
 */
import { shortLines } from './hexMap';
import type { WorkNode } from './workGraph';

export type ChatOrbTone = 'live' | 'attn' | 'bad' | 'done' | 'calm';
export type LabelPlacement = 'bottom' | 'left' | 'right' | 'top';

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
  artifactCount: number;
  round: number;
  loop: Array<'ok' | 'bad' | 'now'>;
  /** Logged tokens across turns (0 when unlogged). */
  totalTokens: number;
  /** Shared files currently edited by 2+ active chats. */
  conflictFiles: string[];
  x: number;
  y: number;
  r: number;
  /** Horizontal outer ring footprint for badges & collision checks. */
  ringExtentX: number;
  /** Vertical outer ring footprint for badges & collision checks. */
  ringExtentY: number;
  orbitRadius: number;
  labelLines: string[];
  /** Radially outward label anchor for moons; arc planets stay cleanly below. */
  labelPlacement: LabelPlacement;
  /** No room for the name beside its neighbours: it is shown when one points at the chat. */
  labelTucked: boolean;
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

export interface SharedFileConflict {
  filePath: string;
  fileName: string;
  chatIds: string[];
}

export type ChatColumnKind = 'recent' | 'running' | 'waiting';

export interface ChatOrbitLayout {
  width: number;
  height: number;
  core: { cx: number; cy: number; r: number; edgeX: number; titleLines: string[]; statsLines: string[] };
  /** `named` on the first ring of each kind only: a kind with many chats has several rings. */
  arcs: Array<{ id: string; radius: number; kind: 'active' | 'recent' | 'earlier'; named: boolean }>;
  columns: Array<{ kind: ChatColumnKind; label: string; x: number; y: number }>;
  planets: ChatPlanet[];
  links: ChatOrbitLink[];
  conflicts: SharedFileConflict[];
  counts: { total: number; running: number; queued: number; needsYou: number; failed: number; done: number };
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
  if (n.status === 'proven' || (n.status === 'done' && !n.untouched)) return 'done';
  return 'calm';
}

/** Counts tangible chat artifacts (touched files + diffs + verification checks) for planet scaling. */
export function chatArtifactCount(n: WorkNode): number {
  const files = (n.files ?? []).length;
  let diffs = 0;
  let checks = 0;
  for (const entry of n.rawLog ?? []) {
    if (entry.diff && entry.diff.trim()) diffs++;
    if (typeof entry.checkPassed === 'boolean') checks++;
  }
  if (diffs === 0 && n.diff && n.diff.trim()) diffs = 1;
  return files + diffs + checks;
}

function tokensOf(n: WorkNode): number {
  return (n.rawLog ?? []).reduce((sum, e) => sum + (typeof e.tokens === 'number' && e.tokens > 0 ? e.tokens : 0), 0);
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
  if (n.status === 'red') return `${prefix}${n.summary?.startsWith('Stopped.') ? 'stopped' : 'failed'}`;
  if (n.status === 'done' || n.status === 'proven') return 'done';
  return 'pinned';
}

function spreadY(count: number, minY: number, maxY: number): number[] {
  if (count <= 0) return [];
  const span = Math.max(0, maxY - minY);
  const center = (minY + maxY) / 2;
  if (count === 1) return [center];
  const desired =
    count === 2
      ? Math.min(270, span * 0.58)
      : count === 3
        ? Math.min(205, span * 0.44)
        : span / Math.max(1, count - 0.12);
  const total = Math.min(span, desired * (count - 1));
  const start = center - total / 2;
  const step = total / (count - 1);
  return Array.from({ length: count }, (_, i) => start + i * step);
}

/** How many rings each kind of chat gets: three chats to a ring as long as there is width for one more, at least one ring each. */
export function ringsPerKind(counts: readonly number[], width: number): number[] {
  const rings = counts.map((n) => Math.max(1, Math.ceil(n / 3)));
  const fit = Math.max(counts.length, Math.floor(width / 172) + 1);
  for (let total = rings.reduce((a, b) => a + b, 0); total > fit; total--) {
    const thinnest = rings.reduce((best, n, i) => (n > 1 && counts[i] / n < counts[best] / rings[best] ? i : best), rings.indexOf(Math.max(...rings)));
    rings[thinnest]--;
  }
  return rings;
}

/** Approximates the planet's text label bounding box in canvas space for collision-avoidance checks. */
export function planetLabelRect(p: ChatPlanet): { left: number; top: number; right: number; bottom: number } {
  const maxChars = Math.max(8, ...p.labelLines.map((l) => l.length));
  const w = Math.min(168, maxChars * 6.8 + 14);
  const h = p.labelLines.length * 15 + 40;
  const padY = Math.max(p.r, p.ringExtentY) + 12;
  const padX = Math.max(p.r, p.ringExtentX) + 12;

  if (p.labelPlacement === 'left') {
    return { left: p.x - padX - w, right: p.x - padX, top: p.y - h / 2, bottom: p.y + h / 2 };
  }
  if (p.labelPlacement === 'right') {
    return { left: p.x + padX, right: p.x + padX + w, top: p.y - h / 2, bottom: p.y + h / 2 };
  }
  if (p.labelPlacement === 'top') {
    return { left: p.x - w / 2, right: p.x + w / 2, top: p.y - padY - h, bottom: p.y - padY };
  }
  return { left: p.x - w / 2, right: p.x + w / 2, top: p.y + padY, bottom: p.y + padY + h };
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The planet with its ring and the file count on the rim. */
export function planetBodyRect(p: ChatPlanet): Rect {
  const up = Math.max(p.r, p.ringExtentY) + (p.fileCount > 0 ? 9 : 0);
  return { left: p.x - p.ringExtentX, right: p.x + p.ringExtentX + (p.fileCount > 0 ? 3 : 0), top: p.y - up, bottom: p.y + Math.max(p.r, p.ringExtentY) };
}

/** The parts joined by " · " on as few lines as fit. */
export function wrapStats(parts: readonly string[], maxChars: number): string[] {
  const lines: string[] = [];
  for (const part of parts) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + part.length + 3 <= maxChars) lines[lines.length - 1] = `${last} · ${part}`;
    else lines.push(part);
  }
  return lines;
}

export function rectsOverlap(a: Rect, b: Rect, pad = 8): boolean {
  return !(
    a.right + pad < b.left ||
    b.right + pad < a.left ||
    a.bottom + pad < b.top ||
    b.bottom + pad < a.top
  );
}

/** The large sun at the right edge, the same for a project and for Projects. */
export function sunPlace(width: number, height: number, right: number, cy: number): { cx: number; cy: number; r: number; edgeX: number } {
  const r = Math.min(460, Math.max(300, height * 0.56));
  const edgeX = width - right - Math.min(235, Math.max(176, width * 0.18));
  return { cx: edgeX + r, cy, r, edgeX };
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
  const safeTop = Math.max(78, room.top + 46);
  const safeBottom = Math.min(H - 84, H - room.bottom - 62);
  const midY = (safeTop + safeBottom) / 2;

  const { cx: coreCx, cy: coreCy, r: coreR, edgeX } = sunPlace(W, H, room.right, midY);

  let running = 0;
  let queued = 0;
  let failed = 0;
  let needsYou = 0;
  let done = 0;
  for (const { node } of chats) {
    if (node.status === 'running') running++;
    else if (node.status === 'queued') queued++;
    else if (node.status === 'red') failed++;
    else if (node.status === 'needs_you') needsYou++;
    else if (node.status === 'done' || node.status === 'proven') done++;
  }
  const bits: string[] = [];
  if (running > 0) bits.push(`${running} running`);
  if (queued > 0) bits.push(`${queued} queued`);
  if (needsYou > 0) bits.push(`${needsYou} ${needsYou === 1 ? 'needs' : 'need'} you`);
  if (failed > 0) bits.push(`${failed} failed`);
  if (done > 0) bits.push(`${done} done`);
  // The text ends 26 px from the right edge and may not run out over the round edge of the sun
  const sunText = W - room.right - 26 - edgeX - 22;
  const core = {
    cx: coreCx,
    cy: coreCy,
    r: coreR,
    edgeX,
    titleLines: shortLines(project.replace(/-/g, ' '), Math.min(13, Math.floor(sunText / 11.5)), 4),
    statsLines:
      chats.length === 0
        ? ['No chats yet']
        : wrapStats([`${chats.length} chat${chats.length === 1 ? '' : 's'}`, ...bits], Math.floor(sunText / 6.1)),
  };

  const columnY = Math.max(room.top + 58, 64);
  const columns: ChatOrbitLayout['columns'] = [
    { kind: 'recent', label: 'RECENT', x: 0, y: columnY },
    { kind: 'running', label: 'RUNNING', x: 0, y: columnY },
    { kind: 'waiting', label: 'WAITING', x: 0, y: columnY },
  ];

  if (chats.length === 0) {
    const left = Math.max(72, room.left + 56);
    const right = W - Math.max(72, room.right + 56);
    columns[0].x = left + (right - left) * 0.16;
    columns[1].x = left + (right - left) * 0.5;
    columns[2].x = left + (right - left) * 0.84;
    return {
      width: W,
      height: H,
      core,
      arcs: [],
      columns,
      planets: [],
      links: [],
      conflicts: [],
      counts: { total: 0, running, queued, needsYou, failed, done },
    };
  }

  // Detect shared-file conflicts among active chats (2+ active chats touching the same file)
  const activeFileOwners = new Map<string, string[]>();
  for (const { node } of chats) {
    if (!['running', 'queued', 'needs_you', 'red'].includes(node.status)) continue;
    const seenFiles = new Set<string>();
    for (const f of node.files ?? []) {
      if (!f.path || seenFiles.has(f.path)) continue;
      seenFiles.add(f.path);
      const arr = activeFileOwners.get(f.path) ?? [];
      arr.push(node.id);
      activeFileOwners.set(f.path, arr);
    }
    if (node.sharedFile && !seenFiles.has(node.sharedFile)) {
      const arr = activeFileOwners.get(node.sharedFile) ?? [];
      arr.push(node.id);
      activeFileOwners.set(node.sharedFile, arr);
    }
  }
  const conflicts: SharedFileConflict[] = [];
  const conflictFilesByChat = new Map<string, string[]>();
  for (const [filePath, chatIds] of activeFileOwners.entries()) {
    if (chatIds.length < 2) continue;
    const slash = filePath.lastIndexOf('/');
    conflicts.push({
      filePath,
      fileName: slash >= 0 ? filePath.slice(slash + 1) : filePath,
      chatIds,
    });
    for (const cid of chatIds) {
      const list = conflictFilesByChat.get(cid) ?? [];
      list.push(filePath);
      conflictFilesByChat.set(cid, list);
    }
  }

  const ids = new Set(chats.map((c) => c.node.id));
  const rank = (c: ChatOrbitInput) => {
    const t = chatOrbTone(c.node);
    return t === 'live' ? 0 : t === 'attn' || t === 'bad' ? 1 : 2;
  };

  const lineageParentOf = new Map<string, string>();
  for (const c of chats) {
    const explicitParent =
      c.node.openedBy && ids.has(c.node.openedBy) && c.node.openedBy !== c.node.id
        ? c.node.openedBy
        : null;
    const dagParent =
      c.node.parentIds.find((id) => id && ids.has(id) && id !== c.node.id) ?? null;
    const pid = explicitParent ?? dagParent;
    if (pid) lineageParentOf.set(c.node.id, pid);
  }

  const columnOf = (c: ChatOrbitInput): ChatColumnKind => {
    if (c.node.status === 'running') return 'running';
    if (c.node.status === 'queued' || c.node.status === 'needs_you' || c.node.status === 'red') return 'waiting';
    return 'recent';
  };
  const ringOf = (column: ChatColumnKind): ChatPlanet['ring'] =>
    column === 'running' ? 'active' : column === 'waiting' ? 'earlier' : 'recent';

  const sortChats = (list: ChatOrbitInput[]) =>
    [...list].sort((a, b) => a.node.updatedMinutesAgo - b.node.updatedMinutesAgo || a.node.id.localeCompare(b.node.id));

  const left = Math.max(96, room.left + 78);
  const right = W - Math.max(96, room.right + 78);
  const span = Math.max(280, right - left);
  columns[0].x = left + span * 0.16;
  columns[1].x = left + span * 0.5;
  columns[2].x = left + span * 0.84;

  const arcs: ChatOrbitLayout['arcs'] = [];
  const planets: ChatPlanet[] = [];

  const estimateRadius = (c: ChatOrbitInput): number => {
    const artifactCount = chatArtifactCount(c.node);
    const status = c.node.status;
    if (status === 'done' || status === 'proven' || status === 'pinned') {
      return Math.min(15, Number((11.2 + Math.min(2.6, Math.sqrt(artifactCount) * 0.7)).toFixed(1)));
    }
    if (status === 'queued') {
      return Math.min(17.5, Number((13.6 + Math.min(2.4, Math.sqrt(artifactCount) * 0.8)).toFixed(1)));
    }
    if (status === 'needs_you') {
      return Math.min(19.5, Number((16.4 + Math.min(2.2, Math.sqrt(artifactCount) * 0.35)).toFixed(1)));
    }
    if (status === 'red') {
      return Math.min(27, Number((21.8 + Math.min(4.2, Math.sqrt(artifactCount) * 1.3)).toFixed(1)));
    }
    return Math.min(28, Number((18.5 + Math.min(9.5, Math.sqrt(artifactCount) * 3.6)).toFixed(1)));
  };

  const buildPlanet = (c: ChatOrbitInput, x: number, y: number): ChatPlanet => {
    const column = columnOf(c);
    const tone = chatOrbTone(c.node);
    const { loop, round } = loopInfo(c.node);
    const fileCount = (c.node.files ?? []).length;
    const artifactCount = chatArtifactCount(c.node);
    const r = estimateRadius(c);
    const rxBase = Math.max(r + 11, r * 1.86);
    const ringMult = round > 1 ? 1.19 : 1;
    const ringExtentX = Number((rxBase * ringMult).toFixed(1));
    const ringExtentY = Number(Math.max(r, rxBase * 0.44 * ringMult).toFixed(1));
    const title = cleanTitle(c.node.title);
    return {
      node: c.node,
      pastKey: c.pastKey,
      title,
      tone,
      statusText: statusLabel(c.node, round),
      ring: ringOf(column),
      parentChatId: lineageParentOf.get(c.node.id) ?? null,
      fileCount,
      artifactCount,
      round,
      loop,
      totalTokens: tokensOf(c.node),
      conflictFiles: conflictFilesByChat.get(c.node.id) ?? [],
      x,
      y,
      r,
      ringExtentX,
      ringExtentY,
      orbitRadius: 0,
      labelLines: shortLines(title, 21, 2),
      labelPlacement: 'bottom',
      labelTucked: false,
    };
  };

  const placeGroup = (items: ChatOrbitInput[], xFor: (c: ChatOrbitInput, i: number, n: number) => number, y0: number, y1: number) => {
    const ys = spreadY(items.length, y0, y1);
    items.forEach((c, i) => {
      planets.push(buildPlanet(c, xFor(c, i, items.length), ys[i] ?? (y0 + y1) / 2));
    });
  };

  const recentChats = sortChats(chats.filter((c) => columnOf(c) === 'recent'));
  const runningChats = sortChats(chats.filter((c) => columnOf(c) === 'running')).reverse();
  const waitingChats = chats.filter((c) => columnOf(c) === 'waiting');
  const needsYouChats = sortChats(waitingChats.filter((c) => c.node.status === 'needs_you'));
  const queuedChats = sortChats(waitingChats.filter((c) => c.node.status === 'queued'));
  const failedChats = sortChats(waitingChats.filter((c) => c.node.status === 'red'));

  const top = safeTop + 58;
  const bottom = safeBottom - 58;
  placeGroup(
    recentChats,
    (_c, i) => columns[0].x + ((i % 2) * 2 - 1) * Math.min(28, span * 0.03),
    top + (bottom - top) * 0.28,
    bottom
  );
  if (runningChats.length === 2) {
    planets.push(buildPlanet(runningChats[0], columns[1].x - span * 0.01, top + (bottom - top) * 0.16));
    planets.push(buildPlanet(runningChats[1], columns[1].x + span * 0.03, top + (bottom - top) * 0.78));
  } else {
    placeGroup(
      runningChats,
      (_c, i) => columns[1].x + (i % 2 === 0 ? -span * 0.02 : span * 0.04),
      top,
      bottom
    );
  }
  placeGroup(
    queuedChats,
    () => left + span * 0.62,
    top + (bottom - top) * 0.34,
    top + (bottom - top) * 0.62
  );
  placeGroup(
    needsYouChats,
    () => left + span * 0.34,
    top + (bottom - top) * 0.48,
    top + (bottom - top) * 0.78
  );
  placeGroup(
    failedChats,
    () => left + span * 0.84,
    top + (bottom - top) * 0.42,
    top + (bottom - top) * 0.78
  );

  const planetById = new Map(planets.map((p) => [p.node.id, p]));
  const minX = left - 8;
  const maxX = right + 8;
  const minY = safeTop + 22;
  const maxY = safeBottom - 36;

  for (let pass = 0; pass < 36; pass++) {
    let movedAny = false;
    for (let i = 0; i < planets.length; i++) {
      const a = planets[i];
      for (let j = i + 1; j < planets.length; j++) {
        const b = planets[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minCenterDist = a.ringExtentX + b.ringExtentX + 28;
        const rectA = planetLabelRect(a);
        const rectB = planetLabelRect(b);
        const labelsHit =
          rectsOverlap(rectA, rectB, 12) ||
          rectsOverlap(rectA, planetBodyRect(b), 2) ||
          rectsOverlap(rectB, planetBodyRect(a), 2);

        if (dist < minCenterDist || labelsHit) {
          movedAny = true;
          let nx = dx / dist;
          let ny = dy / dist;
          if (labelsHit && Math.abs(ny) < 0.45) {
            ny = dy < 0 ? -0.78 : 0.78;
            const len = Math.hypot(nx, ny) || 1;
            nx /= len;
            ny /= len;
          }
          const push = dist < minCenterDist ? (minCenterDist - dist) * 0.58 : 18;
          a.x = Math.max(minX, Math.min(maxX, a.x + nx * push * 0.5));
          a.y = Math.max(minY, Math.min(maxY, a.y + ny * push * 0.5));
          b.x = Math.max(minX, Math.min(maxX, b.x - nx * push * 0.5));
          b.y = Math.max(minY, Math.min(maxY, b.y - ny * push * 0.5));
        }
      }
    }
    if (!movedAny) break;
  }

  const named: Rect[] = [];
  for (const p of [...planets].sort((a, b) => rank(a) - rank(b) || a.node.updatedMinutesAgo - b.node.updatedMinutesAgo)) {
    const label = planetLabelRect(p);
    p.labelTucked =
      named.some((other) => rectsOverlap(label, other, 0)) ||
      planets.some((other) => other !== p && rectsOverlap(label, planetBodyRect(other), 0));
    if (!p.labelTucked) named.push(label);
  }

  const linkKeys = new Set<string>();
  const links: ChatOrbitLink[] = [];
  const addLink = (fromId: string, toId: string, kind: ChatOrbitLink['kind']) => {
    if (fromId === toId) return;
    const key =
      kind === 'parent'
        ? `p:${fromId}->${toId}`
        : `f:${fromId < toId ? `${fromId}|${toId}` : `${toId}|${fromId}`}`;
    if (linkKeys.has(key)) return;
    const a = planetById.get(fromId);
    const b = planetById.get(toId);
    if (!a || !b) return;
    linkKeys.add(key);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const bend = Math.min(36, Math.max(10, dist * 0.14)) * (fromId < toId ? 1 : -1);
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
    columns,
    planets,
    links,
    conflicts,
    counts: { total: chats.length, running, queued, needsYou, failed, done },
  };
}
