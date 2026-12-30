/**
 * Pure orbital layout for the project's CHATS (zero folders, zero config files).
 * - The giant warm semicircle on the RIGHT shows the project + live chat summary.
 * - Active chats (`running`, `queued`, `needs_you`, `red`) orbit nearest to the Core.
 * - Recent chats orbit on the middle arc; older/past chats on the outer arc.
 * - Child/sub-chats (`openedBy` / `parentIds`) orbit around their parent chat as moons with curved tethers.
 * - Enforces strict radial clearance (`parentR + childR + ringPad + 42px`), full all-pairs collision
 *   relaxation across planets, moons, and label boxes, and radially outward moon label orientation.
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

export interface ChatOrbitLayout {
  width: number;
  height: number;
  core: { cx: number; cy: number; r: number; edgeX: number; titleLines: string[]; statsLines: string[] };
  /** `named` on the first ring of each kind only: a kind with many chats has several rings. */
  arcs: Array<{ id: string; radius: number; kind: 'active' | 'recent' | 'earlier'; named: boolean }>;
  planets: ChatPlanet[];
  links: ChatOrbitLink[];
  conflicts: SharedFileConflict[];
  counts: { total: number; running: number; needsYou: number; done: number };
}

export interface ChatOrbitRoom {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** The box in the lower left corner, when there is one: no chat lies under it. */
  corner?: { width: number; height: number };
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

const arcLeftX = (cx: number, cy: number, r: number, y: number): number => {
  const dy = y - cy;
  return cx - Math.sqrt(Math.max(0, r * r - dy * dy));
};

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
  const h = p.labelLines.length * 15 + 26;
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

/** Chooses a moon's label orientation strictly radially outward from its parent planet. */
function chooseOutwardLabelPlacement(moonX: number, moonY: number, parentX: number, parentY: number): LabelPlacement {
  const dx = moonX - parentX;
  const dy = moonY - parentY;
  // Prefer clean horizontal outward placement when moon sits to the left/right of parent
  if (Math.abs(dx) >= Math.abs(dy) * 0.85) {
    return dx < 0 ? 'left' : 'right';
  }
  return dy < 0 ? 'top' : 'bottom';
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
  const safeLeft = Math.max(108, room.left + 92);
  const midY = (safeTop + safeBottom) / 2;

  const coreR = Math.min(460, Math.max(300, H * 0.56));
  const coreVisible = Math.min(235, Math.max(176, W * 0.18));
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

  if (chats.length === 0) {
    return {
      width: W,
      height: H,
      core,
      arcs: [],
      planets: [],
      links: [],
      conflicts: [],
      counts: { total: 0, running, needsYou, done },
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
  const byInputId = new Map(chats.map((c) => [c.node.id, c]));
  const rank = (c: ChatOrbitInput) => {
    const t = chatOrbTone(c.node);
    return t === 'live' ? 0 : t === 'attn' || t === 'bad' ? 1 : 2;
  };

  const lineageParentOf = new Map<string, string>();
  const moonParentOf = new Map<string, string>();
  const moonsOf = new Map<string, ChatOrbitInput[]>();

  for (const c of chats) {
    const explicitParent =
      c.node.openedBy && ids.has(c.node.openedBy) && c.node.openedBy !== c.node.id
        ? c.node.openedBy
        : null;
    const dagParent =
      c.node.parentIds.find((id) => id && ids.has(id) && id !== c.node.id) ?? null;
    const pid = explicitParent ?? dagParent;
    if (!pid) continue;
    lineageParentOf.set(c.node.id, pid);

    const parentInput = byInputId.get(pid);
    const parentSettled = parentInput ? rank(parentInput) > 1 : false;
    const childActive = rank(c) <= 1;
    if (explicitParent || !(parentSettled && childActive)) {
      moonParentOf.set(c.node.id, pid);
    }
  }

  // Cycle guard
  for (const c of chats) {
    const seen = new Set<string>();
    let curr: string | undefined = c.node.id;
    while (curr) {
      if (seen.has(curr)) {
        moonParentOf.delete(curr);
        break;
      }
      seen.add(curr);
      curr = moonParentOf.get(curr);
    }
  }

  // Cap moon nesting depth at 2
  const depthOf = (id: string): number => {
    let d = 0;
    let cur = moonParentOf.get(id);
    while (cur && d < 8) {
      d++;
      cur = moonParentOf.get(cur);
    }
    return d;
  };
  for (const c of chats) {
    if (depthOf(c.node.id) > 2) moonParentOf.delete(c.node.id);
  }

  for (const c of chats) {
    const mp = moonParentOf.get(c.node.id);
    if (!mp) continue;
    const arr = moonsOf.get(mp) ?? [];
    arr.push(c);
    moonsOf.set(mp, arr);
  }

  const rootChats = chats.filter((c) => !moonParentOf.has(c.node.id));
  const sortChats = (list: ChatOrbitInput[]) =>
    [...list].sort((a, b) => rank(a) - rank(b) || a.node.updatedMinutesAgo - b.node.updatedMinutesAgo || a.node.id.localeCompare(b.node.id));

  const active = sortChats(rootChats.filter((c) => rank(c) <= 1));
  const rest = sortChats(rootChats.filter((c) => rank(c) > 1));
  const recent = rest.filter((c) => !c.pastKey && c.node.updatedMinutesAgo < 24 * 60).slice(0, 6);
  const recentIds = new Set(recent.map((c) => c.node.id));
  const earlier = rest.filter((c) => !recentIds.has(c.node.id)).slice(0, 8);

  const buckets: Array<{ kind: 'active' | 'recent' | 'earlier'; items: ChatOrbitInput[] }> = [];
  if (active.length > 0) buckets.push({ kind: 'active', items: active });
  if (recent.length > 0) buckets.push({ kind: 'recent', items: recent });
  if (earlier.length > 0) buckets.push({ kind: 'earlier', items: earlier });

  const rightStart = edgeX - Math.max(115, Math.min(168, (edgeX - safeLeft) * 0.2));
  const leftEnd = safeLeft + 44;
  const spanX = Math.max(240, rightStart - leftEnd);

  const arcs: ChatOrbitLayout['arcs'] = [];
  const planets: ChatPlanet[] = [];

  const estimateRadius = (c: ChatOrbitInput, ring: ChatPlanet['ring'], moonDepth = 0): number => {
    const tone = chatOrbTone(c.node);
    const artifactCount = chatArtifactCount(c.node);
    const baseR =
      ring === 'moon'
        ? moonDepth >= 2
          ? 8.5
          : 10.5
        : tone === 'live'
          ? 16.5
          : tone === 'attn' || tone === 'bad'
            ? 15.5
            : 13;
    const growth =
      ring === 'moon'
        ? Math.min(5.5, Math.sqrt(artifactCount) * 2.1)
        : Math.min(11.5, Math.sqrt(artifactCount) * 4.0);
    return Math.min(28, Number((baseR + growth).toFixed(1)));
  };

  const buildPlanet = (
    c: ChatOrbitInput,
    x: number,
    y: number,
    ring: ChatPlanet['ring'],
    orbitRadius: number,
    moonDepth = 0,
    labelPlacement: LabelPlacement = 'bottom'
  ): ChatPlanet => {
    const tone = chatOrbTone(c.node);
    const { loop, round } = loopInfo(c.node);
    const fileCount = (c.node.files ?? []).length;
    const artifactCount = chatArtifactCount(c.node);
    const r = estimateRadius(c, ring, moonDepth);
    const rxBase = Math.max(r + 11, r * 1.86);
    const ringMult = round > 1 ? 1.19 : 1;
    const ringExtentX = Number((rxBase * ringMult).toFixed(1));
    const ringExtentY = Number(Math.max(r, rxBase * 0.44 * ringMult).toFixed(1));
    const totalTokens = tokensOf(c.node);
    const title = cleanTitle(c.node.title);
    const labelLines = shortLines(title, ring === 'moon' ? 17 : 21, 2);
    return {
      node: c.node,
      pastKey: c.pastKey,
      title,
      tone,
      statusText: statusLabel(c.node, round),
      ring,
      parentChatId: lineageParentOf.get(c.node.id) ?? null,
      fileCount,
      artifactCount,
      round,
      loop,
      totalTokens,
      conflictFiles: conflictFilesByChat.get(c.node.id) ?? [],
      x,
      y,
      r,
      ringExtentX,
      ringExtentY,
      orbitRadius,
      labelLines,
      labelPlacement,
      labelTucked: false,
    };
  };

  const placeMoons = (parentPlanet: ChatPlanet, depth: number, outwardAngle: number) => {
    const kids = sortChats(moonsOf.get(parentPlanet.node.id) ?? []).slice(0, 6);
    if (kids.length === 0) return;
    const spreadArc = kids.length === 1 ? 0 : Math.min(Math.PI * 1.05, 0.64 * (kids.length - 1));
    kids.forEach((kid, ki) => {
      const childR = estimateRadius(kid, 'moon', depth);
      const childRingPad = Math.max(childR + 11, childR * 1.86) - childR;
      const parentRingPad = Math.max(0, parentPlanet.ringExtentX - parentPlanet.r);
      // Enforce strict radial clearance: parentR + childR + combined ring pads + 42px
      const moonR = Math.max(
        depth === 1 ? 112 : 88,
        parentPlanet.r + childR + parentRingPad + childRingPad + 42
      );
      const a =
        kids.length === 1
          ? outwardAngle
          : outwardAngle - spreadArc / 2 + (ki * spreadArc) / (kids.length - 1);
      let mx = parentPlanet.x + moonR * Math.cos(a);
      let my = parentPlanet.y + moonR * Math.sin(a);
      // If pushing too close to left edge, swing gracefully up or down around parent while maintaining exact moonR
      if (mx < safeLeft + 12) {
        const altAngle = parentPlanet.y > midY ? -Math.PI * 0.64 : Math.PI * 0.64;
        mx = parentPlanet.x + moonR * Math.cos(altAngle);
        my = parentPlanet.y + moonR * Math.sin(altAngle);
      }
      mx = Math.max(safeLeft + 6, Math.min(edgeX - 66, mx));
      my = Math.max(safeTop + 16, Math.min(safeBottom - 34, my));

      const placement = chooseOutwardLabelPlacement(mx, my, parentPlanet.x, parentPlanet.y);
      const moonPlanet = buildPlanet(kid, mx, my, 'moon', moonR, depth, placement);
      planets.push(moonPlanet);
      if (depth < 2) {
        placeMoons(moonPlanet, depth + 1, Math.atan2(my - parentPlanet.y, mx - parentPlanet.x));
      }
    });
  };

  const perKind = ringsPerKind(buckets.map((b) => b.items.length), spanX);
  const lanes = buckets.flatMap((b, bi) => {
    const size = Math.ceil(b.items.length / perKind[bi]);
    return Array.from({ length: perKind[bi] }, (_, i) => ({ kind: b.kind, named: i === 0, items: b.items.slice(i * size, (i + 1) * size) }));
  });
  lanes.forEach((b, bi) => {
    const frac = lanes.length === 1 ? 0.34 : bi / (lanes.length - 1);
    const targetX = rightStart - spanX * (0.04 + frac * (lanes.length > 2 ? 0.96 : 0.78));
    const radius = Math.max(coreR + 112 + bi * 40, coreCx - targetX);
    arcs.push({ id: `chat-arc-${b.kind}-${bi}`, radius, kind: b.kind, named: b.named });

    const ys = spreadY(b.items.length, safeTop + 26, safeBottom - 46);
    b.items.forEach((c, i) => {
      const y = ys[i];
      const x = Math.max(safeLeft + 24, arcLeftX(coreCx, coreCy, radius, y));
      const p = buildPlanet(c, x, y, b.kind, radius, 0, 'bottom');
      planets.push(p);

      // Orbit recursive sub-chats radially outward away from the right Core (or down-left when near left edge)
      const hasRoomLeft = x - safeLeft > 150;
      const baseAngle = hasRoomLeft
        ? y < midY
          ? Math.PI * 0.86
          : Math.PI * 1.14
        : y < midY
          ? Math.PI * 0.38
          : -Math.PI * 0.38;
      placeMoons(p, 1, baseAngle);
    });
  });

  // Full all-pairs collision-relaxation pass across ALL planets, moons, AND label bounding boxes!
  const planetById = new Map(planets.map((p) => [p.node.id, p]));
  const syncMoonLabel = (p: ChatPlanet) => {
    if (p.ring !== 'moon' || !p.parentChatId) return;
    const parent = planetById.get(p.parentChatId);
    if (!parent) return;
    let next = chooseOutwardLabelPlacement(p.x, p.y, parent.x, parent.y);
    // Guard against left-edge clipping when a left-oriented moon sits close to the sidebar
    if (next === 'left' && p.x - p.ringExtentX < safeLeft + 92) {
      next = p.y <= parent.y ? 'top' : 'bottom';
    }
    p.labelPlacement = next;
  };

  const corner: Rect | null = room.corner
    ? { left: 0, right: room.left + room.corner.width, top: H - room.bottom - room.corner.height, bottom: H }
    : null;
  const outOfCorner = (p: ChatPlanet) => {
    if (!corner) return;
    const label = planetLabelRect(p);
    const body = planetBodyRect(p);
    const all = { left: Math.min(label.left, body.left), right: 0, top: 0, bottom: Math.max(label.bottom, body.bottom) };
    if (all.left < corner.right + 8 && all.bottom > corner.top - 8) p.y -= all.bottom - (corner.top - 8);
  };

  for (let pass = 0; pass < 32; pass++) {
    for (const p of planets) syncMoonLabel(p);
    let movedAny = false;
    for (let i = 0; i < planets.length; i++) {
      const a = planets[i];
      for (let j = i + 1; j < planets.length; j++) {
        const b = planets[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const isParentChild = a.parentChatId === b.node.id || b.parentChatId === a.node.id;
        const minCenterDist = isParentChild
          ? a.ringExtentX + b.ringExtentX + 42
          : a.ringExtentX + b.ringExtentX + 28;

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
          // When horizontally constrained near the left wall and labels collide, separate vertically too!
          if (labelsHit && Math.abs(ny) < 0.45) {
            ny = dy < 0 ? -0.78 : 0.78;
            const len = Math.hypot(nx, ny) || 1;
            nx /= len;
            ny /= len;
          }
          const push = dist < minCenterDist ? (minCenterDist - dist) * 0.58 : 18;

          const aIsMoon = a.ring === 'moon';
          const bIsMoon = b.ring === 'moon';
          const weightA = aIsMoon && !bIsMoon ? 0.8 : !aIsMoon && bIsMoon ? 0.2 : 0.5;
          const weightB = 1 - weightA;

          a.x = Math.max(safeLeft + 6, Math.min(edgeX - 62, a.x + nx * push * weightA));
          a.y = Math.max(safeTop + 18, Math.min(safeBottom - 40, a.y + ny * push * weightA));
          b.x = Math.max(safeLeft + 6, Math.min(edgeX - 62, b.x - nx * push * weightB));
          b.y = Math.max(safeTop + 18, Math.min(safeBottom - 40, b.y - ny * push * weightB));
        }
      }
    }
    planets.forEach(outOfCorner);
    if (!movedAny) break;
  }
  for (const p of planets) syncMoonLabel(p);

  // Chats at work keep their names first, then the newest; a name that still runs into something waits for the pointer
  const named: Rect[] = [];
  for (const p of [...planets].sort((a, b) => rank(a) - rank(b) || a.node.updatedMinutesAgo - b.node.updatedMinutesAgo)) {
    const label = planetLabelRect(p);
    p.labelTucked =
      named.some((other) => rectsOverlap(label, other, 0)) ||
      planets.some((other) => other !== p && rectsOverlap(label, planetBodyRect(other), 0));
    if (!p.labelTucked) named.push(label);
  }

  // Links between chats: parent -> sub-chat and shared touched files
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
    planets,
    links,
    conflicts,
    counts: { total: chats.length, running, needsYou, done },
  };
}
