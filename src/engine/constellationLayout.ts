/**
 * Pure constellation layout engine for Inbox mode.
 * Each chat is a star or constellation whose size, brightness, and star count
 * grow directly from its real artifacts (touched files, diffs, verification steps,
 * sub-chats, and substantial replies). Stars inside a constellation connect via
 * a deterministic Minimum Spanning Tree (Prim's) so shapes feel astronomical and calm.
 */
import type { WorkNode } from './workGraph';

export type StarTone = 'live' | 'attn' | 'bad' | 'done' | 'calm';
export type ArtifactKind = 'file' | 'diff' | 'check' | 'subchat' | 'output';

export interface ConstellationArtifact {
  id: string;
  kind: ArtifactKind;
  label: string;
}

export interface SkyStar {
  id: string;
  x: number;
  y: number;
  r: number;
  kind: 'anchor' | ArtifactKind;
  label: string;
}

export interface SkyLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface SkyConstellation {
  node: WorkNode;
  pastKey?: string;
  title: string;
  tone: StarTone;
  artifacts: ConstellationArtifact[];
  artifactCount: number;
  /** Counts broken down by real artifact type for tooltips/summaries. */
  breakdown: { files: number; diffs: number; checks: number; subchats: number; outputs: number };
  /** True when the chat has >= 2 real artifacts and forms a connected constellation. */
  isConstellation: boolean;
  /** Visual radius reserved around the constellation center. */
  spread: number;
  /** Anchor star position (always stars[0]). */
  cx: number;
  cy: number;
  stars: SkyStar[];
  lines: SkyLine[];
  /** Magnitude tier: 1 (single star), 2 (cluster), 3 (major constellation). */
  tier: 1 | 2 | 3;
}

export interface SkyBridge {
  id: string;
  fromId: string;
  toId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  reason: 'parent' | 'file';
}

export interface SkyLayout {
  width: number;
  height: number;
  constellations: SkyConstellation[];
  bridges: SkyBridge[];
  summary: { total: number; constellations: number; active: number; totalArtifacts: number };
}

export interface SkyRoom {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SkyChatEntry {
  node: WorkNode;
  pastKey?: string;
}

const hashString = (s: string): number => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
};

const makeRng = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
};

export const cleanStarTitle = (title: string): string => title.replace(/^\[[^\]]+\]\s+(?=\S)/, '').trim() || 'Untitled note';

export function starToneOf(node: WorkNode): StarTone {
  if (node.status === 'running' || node.status === 'queued') return 'live';
  if (node.status === 'red') return 'bad';
  if (node.status === 'needs_you') return 'attn';
  if (node.status === 'done' || node.status === 'proven') return 'done';
  return 'calm';
}

/** Extract real, deduplicated artifacts attached to a chat node. */
export function extractChatArtifacts(
  node: WorkNode,
  childrenByParent: ReadonlyMap<string, readonly WorkNode[]>
): { artifacts: ConstellationArtifact[]; breakdown: SkyConstellation['breakdown'] } {
  const artifacts: ConstellationArtifact[] = [];
  const seenFiles = new Set<string>();
  let diffs = 0;
  let checks = 0;
  let subchats = 0;
  let outputs = 0;

  for (const f of node.files ?? []) {
    if (!f.path || seenFiles.has(f.path)) continue;
    seenFiles.add(f.path);
    const base = f.path.slice(f.path.lastIndexOf('/') + 1);
    artifacts.push({ id: `file:${f.path}`, kind: 'file', label: base || f.path });
  }

  const log = node.rawLog ?? [];
  let hasLogDiff = false;
  log.forEach((entry, idx) => {
    if (entry.diff && entry.diff.trim()) {
      hasLogDiff = true;
      diffs++;
      artifacts.push({ id: `diff:${idx}`, kind: 'diff', label: `Diff #${diffs}` });
    }
    if (entry.checkPassed === true || entry.checkPassed === false) {
      checks++;
      artifacts.push({ id: `check:${idx}`, kind: 'check', label: entry.checkPassed ? 'Check passed' : 'Check failed' });
    } else if (entry.role === 'assistant' && entry.content.trim().length >= 80 && outputs < 6) {
      outputs++;
      artifacts.push({ id: `out:${idx}`, kind: 'output', label: `Reply #${outputs}` });
    }
  });

  if (!hasLogDiff && node.diff && node.diff.trim()) {
    diffs++;
    artifacts.push({ id: 'diff:root', kind: 'diff', label: 'Patch diff' });
  }

  // Count distinct verify/fix rounds from loopPath if no explicit log checks were captured
  if (checks === 0 && node.loopPath && node.loopPath.length > 0) {
    const verifySteps = node.loopPath.filter((s) => s === 'check' || s === 'prove');
    verifySteps.forEach((step, idx) => {
      checks++;
      artifacts.push({ id: `loop:${idx}`, kind: 'check', label: step === 'prove' ? 'Proven step' : 'Verified step' });
    });
  }

  const kids = childrenByParent.get(node.id) ?? [];
  for (const child of kids) {
    subchats++;
    artifacts.push({ id: `sub:${child.id}`, kind: 'subchat', label: cleanStarTitle(child.title) });
  }

  return {
    artifacts,
    breakdown: { files: seenFiles.size, diffs, checks, subchats, outputs },
  };
}

/** Connect points via Prim's Minimum Spanning Tree so constellations look organic and clean. */
function buildMst(pts: ReadonlyArray<{ x: number; y: number }>): SkyLine[] {
  const n = pts.length;
  if (n <= 1) return [];
  const used = new Array<boolean>(n).fill(false);
  used[0] = true;
  const lines: SkyLine[] = [];
  for (let step = 0; step < n - 1; step++) {
    let bestU = -1;
    let bestV = -1;
    let bestD = Infinity;
    for (let u = 0; u < n; u++) {
      if (!used[u]) continue;
      for (let v = 0; v < n; v++) {
        if (used[v]) continue;
        const d = Math.hypot(pts[u].x - pts[v].x, pts[u].y - pts[v].y);
        if (d < bestD) {
          bestD = d;
          bestU = u;
          bestV = v;
        }
      }
    }
    if (bestU >= 0 && bestV >= 0) {
      used[bestV] = true;
      lines.push({ x1: pts[bestU].x, y1: pts[bestU].y, x2: pts[bestV].x, y2: pts[bestV].y });
    }
  }
  return lines;
}

const MAX_DRAWN_ARTIFACT_STARS = 14;

/** Build local star coordinates + MST lines around (0, 0) for a single constellation. */
function buildLocalConstellation(
  seed: number,
  artifacts: readonly ConstellationArtifact[],
  tier: 1 | 2 | 3,
  spread: number
): { stars: SkyStar[]; lines: SkyLine[] } {
  const rnd = makeRng(seed);
  const anchorR = tier === 3 ? 6.4 : tier === 2 ? 4.8 : 3.4;
  const stars: SkyStar[] = [{ id: 'anchor', x: 0, y: 0, r: anchorR, kind: 'anchor', label: '' }];
  const shown = artifacts.slice(0, MAX_DRAWN_ARTIFACT_STARS);

  const count = shown.length;
  if (count > 0) {
    // Organic elliptical/radial placement with gentle angular jitter so no two constellations look stamped
    const baseAngle = rnd() * Math.PI * 2;
    const stretchX = 0.85 + rnd() * 0.4;
    const stretchY = 0.72 + rnd() * 0.36;
    const tilt = rnd() * Math.PI;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);

    shown.forEach((art, i) => {
      const a = baseAngle + (i * Math.PI * 2) / count + (rnd() - 0.5) * (count > 4 ? 0.55 : 0.4);
      const ringFrac = count <= 2 ? 0.62 + rnd() * 0.2 : 0.36 + ((i % 2) * 0.28 + rnd() * 0.28);
      const rawR = Math.max(18, spread * Math.min(0.92, ringFrac));
      const lx = rawR * Math.cos(a) * stretchX;
      const ly = rawR * Math.sin(a) * stretchY;
      const x = lx * ct - ly * st;
      const y = lx * st + ly * ct;
      const r = art.kind === 'subchat' ? 3.2 : art.kind === 'file' ? 2.6 : art.kind === 'diff' ? 2.4 : 2.1;
      stars.push({ id: art.id, x, y, r, kind: art.kind, label: art.label });
    });
  }

  return { stars, lines: buildMst(stars) };
}

/**
 * Compute deterministic sky layout for all Inbox chats.
 * Larger constellations (more real artifacts) get more breathing room and brighter hero placement.
 */
export function computeSkyLayout(
  entries: readonly SkyChatEntry[],
  width: number,
  height: number,
  room: SkyRoom
): SkyLayout {
  const W = Math.max(640, width);
  const H = Math.max(460, height);
  const safeTop = Math.max(82, room.top + 54);
  const safeBottom = Math.min(H - 64, H - room.bottom - 52);
  const safeLeft = Math.max(68, room.left + 58);
  const safeRight = Math.min(W - 68, W - room.right - 58);

  const usableW = Math.max(360, safeRight - safeLeft);
  const usableH = Math.max(240, safeBottom - safeTop);
  const skyCx = (safeLeft + safeRight) / 2;
  const skyCy = (safeTop + safeBottom) / 2;

  // Map child/sub-chat links among visible entries
  const entryIds = new Set(entries.map((e) => e.node.id));
  const childrenByParent = new Map<string, WorkNode[]>();
  for (const e of entries) {
    const parentId = [e.node.openedBy, ...e.node.parentIds].find((id) => id && entryIds.has(id) && id !== e.node.id);
    if (!parentId) continue;
    const arr = childrenByParent.get(parentId) ?? [];
    arr.push(e.node);
    childrenByParent.set(parentId, arr);
  }

  const pre = entries
    .map((e) => {
      const { artifacts, breakdown } = extractChatArtifacts(e.node, childrenByParent);
      const count = artifacts.length;
      const tier: 1 | 2 | 3 = count >= 4 ? 3 : count >= 2 ? 2 : 1;
      const spread = tier === 3 ? Math.min(92, 48 + Math.sqrt(count) * 14) : tier === 2 ? 36 + count * 6 : 22;
      return { entry: e, artifacts, breakdown, count, tier, spread };
    })
    .sort((a, b) => b.count - a.count || a.entry.node.updatedMinutesAgo - b.entry.node.updatedMinutesAgo || a.entry.node.id.localeCompare(b.entry.node.id));

  // Initial golden-angle spiral placement (hero constellations near inner-middle sky, lone stars sprinkled around)
  const placed = pre.map((item, idx) => {
    const seed = hashString(item.entry.node.id);
    const rnd = makeRng(seed);
    if (pre.length === 1) {
      return { ...item, seed, cx: skyCx, cy: skyCy };
    }
    const golden = idx * 2.399963229728653;
    const radial = Math.sqrt((idx + 0.35) / Math.max(1, pre.length));
    const jitter = (rnd() - 0.5) * 0.14;
    const cx = skyCx + Math.cos(golden + jitter) * (usableW * 0.42) * radial;
    const cy = skyCy + Math.sin(golden + jitter) * (usableH * 0.40) * radial;
    return { ...item, seed, cx, cy };
  });

  // Gentle relaxation passes so constellation footprints never overlap
  const iterations = Math.min(48, Math.max(18, placed.length * 3));
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = a.spread + b.spread + 26;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.42;
          const nx = dx / dist;
          const ny = dy / dist;
          const weightA = a.tier >= b.tier ? 0.35 : 0.65;
          const weightB = 1 - weightA;
          a.cx -= nx * push * weightA;
          a.cy -= ny * push * weightA;
          b.cx += nx * push * weightB;
          b.cy += ny * push * weightB;
        }
      }
      const p = placed[i];
      const padX = Math.min(p.spread * 0.72 + 24, usableW * 0.3);
      const padY = Math.min(p.spread * 0.62 + 22, usableH * 0.3);
      p.cx = Math.max(safeLeft + padX * 0.45, Math.min(safeRight - padX * 0.45, p.cx));
      p.cy = Math.max(safeTop + padY * 0.45, Math.min(safeBottom - padY * 0.45, p.cy));
    }
  }

  let constellationsCount = 0;
  let activeCount = 0;
  let totalArtifacts = 0;

  const constellations: SkyConstellation[] = placed.map((p) => {
    const local = buildLocalConstellation(p.seed, p.artifacts, p.tier, p.spread);
    const stars = local.stars.map((s) => ({ ...s, x: p.cx + s.x, y: p.cy + s.y }));
    const lines = local.lines.map((l) => ({ x1: p.cx + l.x1, y1: p.cy + l.y1, x2: p.cx + l.x2, y2: p.cy + l.y2 }));
    const isConstellation = p.count >= 2;
    const tone = starToneOf(p.entry.node);
    if (isConstellation) constellationsCount++;
    if (tone === 'live' || tone === 'attn' || tone === 'bad') activeCount++;
    totalArtifacts += p.count;

    return {
      node: p.entry.node,
      pastKey: p.entry.pastKey,
      title: cleanStarTitle(p.entry.node.title),
      tone,
      artifacts: p.artifacts,
      artifactCount: p.count,
      breakdown: p.breakdown,
      isConstellation,
      spread: p.spread,
      cx: p.cx,
      cy: p.cy,
      stars,
      lines,
      tier: p.tier,
    };
  });

  // Real sky bridges between related constellations (parent/child or shared touched file)
  const byId = new Map(constellations.map((c) => [c.node.id, c]));
  const fileOwners = new Map<string, string[]>();
  for (const c of constellations) {
    for (const f of c.node.files ?? []) {
      if (!f.path) continue;
      const list = fileOwners.get(f.path) ?? [];
      list.push(c.node.id);
      fileOwners.set(f.path, list);
    }
  }
  const bridgeKeys = new Set<string>();
  const bridges: SkyBridge[] = [];
  const addBridge = (fromId: string, toId: string, reason: SkyBridge['reason']) => {
    if (fromId === toId) return;
    const key = fromId < toId ? `${fromId}|${toId}` : `${toId}|${fromId}`;
    if (bridgeKeys.has(key)) return;
    const a = byId.get(fromId);
    const b = byId.get(toId);
    if (!a || !b) return;
    bridgeKeys.add(key);
    bridges.push({ id: key, fromId, toId, x1: a.cx, y1: a.cy, x2: b.cx, y2: b.cy, reason });
  };
  for (const c of constellations) {
    const parentId = [c.node.openedBy, ...c.node.parentIds].find((id) => id && byId.has(id) && id !== c.node.id);
    if (parentId) addBridge(parentId, c.node.id, 'parent');
  }
  for (const owners of fileOwners.values()) {
    for (let i = 0; i < owners.length; i++) {
      for (let j = i + 1; j < owners.length; j++) {
        addBridge(owners[i], owners[j], 'file');
      }
    }
  }

  return {
    width: W,
    height: H,
    constellations,
    bridges,
    summary: {
      total: constellations.length,
      constellations: constellationsCount,
      active: activeCount,
      totalArtifacts,
    },
  };
}
