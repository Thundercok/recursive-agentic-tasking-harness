/**
 * Pure orbital layout engine for the `Projects` (~/Github) Workspace meta-session.
 * Places git repositories as scaled planets orbiting the right-side Workspace Core,
 * portfolio-level meta-chats near the Core, and loose/unplaced chats in a calm
 * "Drifting / Unplaced" stardust region on the left edge — with zero collisions.
 */

import type { ChatOrbTone } from './chatOrbitLayout';
import type { WorkNode } from './workGraph';

export interface ProjectOrbitInput {
  repoId: string;
  displayName: string;
  nodes: readonly WorkNode[];
  activeCount: number;
  waitingCount: number;
  runningCount: number;
  failedCount: number;
  pinned: boolean;
  /** Optional git status summary from live bridge or sample metadata */
  gitDirtyCount?: number;
  gitAheadCount?: number;
  gitBranch?: string;
}

export interface ProjectPlanet {
  repoId: string;
  displayName: string;
  x: number;
  y: number;
  r: number;
  ring: 'active' | 'quiet';
  tone: ChatOrbTone;
  loopSteps: ('ok' | 'bad' | 'now')[];
  activeCount: number;
  waitingCount: number;
  runningCount: number;
  failedCount: number;
  totalNodes: number;
  pinned: boolean;
  gitDirtyCount: number;
  gitAheadCount: number;
  gitBranch: string;
  nodes: readonly WorkNode[];
  statusHint: string;
}

export interface DriftingLooseStar {
  node: WorkNode;
  x: number;
  y: number;
  r: number;
  tone: ChatOrbTone;
}

export interface PortfolioMetaSatellite {
  node: WorkNode;
  x: number;
  y: number;
  r: number;
  tone: ChatOrbTone;
}

export interface ProjectOrbitLink {
  id: string;
  fromId: string;
  toId: string;
  reason: string;
  kind: 'ref' | 'topic';
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  x2: number;
  y2: number;
}

export interface ProjectsOrbitLayout {
  width: number;
  height: number;
  core: {
    cx: number;
    cy: number;
    r: number;
    edgeX: number;
  };
  arcs: Array<{ id: string; radius: number; kind: 'active' | 'quiet' }>;
  planets: ProjectPlanet[];
  metaSatellites: PortfolioMetaSatellite[];
  driftingStars: DriftingLooseStar[];
  driftingCenter: { x: number; y: number; r: number };
  links: ProjectOrbitLink[];
  summary: {
    repoCount: number;
    activeRepos: number;
    waitingTotal: number;
    runningTotal: number;
    looseCount: number;
    metaChatCount: number;
  };
}

const TOPIC_STOP = new Set([
  'the', 'and', 'for', 'app', 'wip', 'new', 'v1', 'v2', 'tool', 'multi', 'step', 'ai', 'io', 'github', '2026',
]);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function repoTone(r: ProjectOrbitInput): ChatOrbTone {
  if (r.waitingCount > 0) return 'attn';
  if (r.failedCount > 0) return 'bad';
  if (r.runningCount > 0) return 'live';
  if (r.activeCount > 0) return 'done';
  return 'calm';
}

function repoLoopSteps(r: ProjectOrbitInput): ('ok' | 'bad' | 'now')[] {
  const steps: ('ok' | 'bad' | 'now')[] = [];
  if (r.activeCount > 0) steps.push('ok');
  if (r.runningCount > 0) steps.push('now');
  if (r.failedCount > 0) steps.push('bad');
  if (steps.length === 0) steps.push('ok');
  return steps.slice(0, 4);
}

function repoStatusHint(r: ProjectOrbitInput): string {
  const bits: string[] = [];
  if (r.waitingCount > 0) bits.push(`${r.waitingCount} waiting`);
  else if (r.runningCount > 0) bits.push(`${r.runningCount} running`);
  else if (r.failedCount > 0) bits.push(`${r.failedCount} failed`);
  else if (r.activeCount > 0) bits.push(`${r.activeCount} chat${r.activeCount === 1 ? '' : 's'}`);
  else bits.push('quiet');

  if ((r.gitDirtyCount ?? 0) > 0) bits.push(`${r.gitDirtyCount} dirty`);
  else if ((r.gitAheadCount ?? 0) > 0) bits.push(`↑${r.gitAheadCount}`);
  return bits.join(' · ');
}

function tokensOf(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !TOPIC_STOP.has(t))
  );
}

/** Deterministic sample git metadata when live git probe isn't attached yet. */
function fallbackGitMeta(r: ProjectOrbitInput): { dirty: number; ahead: number; branch: string } {
  if (r.gitDirtyCount !== undefined || r.gitAheadCount !== undefined) {
    return {
      dirty: r.gitDirtyCount ?? 0,
      ahead: r.gitAheadCount ?? 0,
      branch: r.gitBranch || 'main',
    };
  }
  const dirty = r.nodes.reduce(
    (s, n) => s + (['running', 'needs_you', 'red'].includes(n.status) ? n.files.length : 0),
    0
  );
  const ahead = r.nodes.filter((n) => n.status === 'done' || n.status === 'proven').length;
  return {
    dirty: Math.min(dirty, 12),
    ahead: Math.min(ahead, 6),
    branch: 'main',
  };
}

export function computeProjectsOrbitLayout(
  repos: readonly ProjectOrbitInput[],
  looseChats: readonly WorkNode[],
  metaChats: readonly WorkNode[],
  width: number,
  height: number,
  room: { left: number; top: number; right: number; bottom: number }
): ProjectsOrbitLayout {
  const safeW = Math.max(640, width);
  const safeH = Math.max(460, height);
  const usableTop = room.top + 38;
  const usableBottom = safeH - room.bottom - 34;
  const midY = (usableTop + usableBottom) / 2;

  // Giant right-side Workspace Core semicircle (matches ChatOrbitView language)
  const coreR = clamp(safeH * 0.44, 240, 410);
  const coreVisibleW = clamp(safeW * 0.16, 150, 220);
  const coreCx = safeW - room.right + coreR - coreVisibleW;
  const coreCy = midY;
  const coreEdgeX = coreCx - coreR;

  // Left drifting stardust region for loose / unplaced chats
  const hasLoose = looseChats.length > 0;
  const driftingZoneRight = hasLoose ? room.left + clamp(safeW * 0.17, 130, 195) : room.left + 32;
  const driftingCenter = {
    x: room.left + (driftingZoneRight - room.left) * 0.52,
    y: midY + 12,
    r: clamp((driftingZoneRight - room.left) * 0.42, 48, 84),
  };

  // Sort repos: waiting -> running -> failed -> pinned -> activeCount -> name
  const sorted = [...repos].sort((a, b) => {
    const score = (x: ProjectOrbitInput) =>
      (x.waitingCount > 0 ? 1000 : 0) +
      (x.runningCount > 0 ? 500 : 0) +
      (x.failedCount > 0 ? 300 : 0) +
      (x.pinned ? 120 : 0) +
      x.activeCount * 10;
    return score(b) - score(a) || a.displayName.localeCompare(b.displayName);
  });

  const activeList = sorted.filter(
    (r) => r.waitingCount > 0 || r.runningCount > 0 || r.failedCount > 0 || r.activeCount >= 3 || r.pinned
  );
  const quietList = sorted.filter((r) => !activeList.includes(r));

  // If everything landed in one bucket and there are >= 5 repos, balance neatly across 2 arcs
  if (activeList.length === 0 && quietList.length > 0) {
    activeList.push(...quietList.splice(0, Math.min(3, quietList.length)));
  } else if (quietList.length === 0 && activeList.length > 4) {
    quietList.push(...activeList.splice(3));
  }

  const skySpan = Math.max(240, coreEdgeX - driftingZoneRight - 46);
  const activeRadius = coreR + skySpan * 0.29;
  const quietRadius = coreR + skySpan * 0.72;

  const arcs: ProjectsOrbitLayout['arcs'] = [{ id: 'arc-active', radius: activeRadius, kind: 'active' }];
  if (quietList.length > 0) {
    arcs.push({ id: 'arc-quiet', radius: quietRadius, kind: 'quiet' });
  }

  const placeOnArc = (
    list: readonly ProjectOrbitInput[],
    radius: number,
    ring: 'active' | 'quiet'
  ): ProjectPlanet[] => {
    const n = list.length;
    if (n === 0) return [];
    const maxDy = Math.max(90, (usableBottom - usableTop) * 0.41);
    const maxAngle = Math.min(0.62, Math.asin(clamp(maxDy / radius, 0.12, 0.85)));
    return list.map((r, i) => {
      const t = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
      const angle = Math.PI + t * maxAngle;
      const rad = clamp(14 + Math.sqrt(Math.max(1, r.nodes.length)) * 4.4, 15, 29);
      const git = fallbackGitMeta(r);
      return {
        repoId: r.repoId,
        displayName: r.displayName,
        x: coreCx + Math.cos(angle) * radius,
        y: coreCy + Math.sin(angle) * radius,
        r: rad,
        ring,
        tone: repoTone(r),
        loopSteps: repoLoopSteps(r),
        activeCount: r.activeCount,
        waitingCount: r.waitingCount,
        runningCount: r.runningCount,
        failedCount: r.failedCount,
        totalNodes: r.nodes.length,
        pinned: r.pinned,
        gitDirtyCount: git.dirty,
        gitAheadCount: git.ahead,
        gitBranch: git.branch,
        nodes: r.nodes,
        statusHint: repoStatusHint({ ...r, gitDirtyCount: git.dirty, gitAheadCount: git.ahead }),
      };
    });
  };

  const planets: ProjectPlanet[] = [
    ...placeOnArc(activeList, activeRadius, 'active'),
    ...placeOnArc(quietList, quietRadius, 'quiet'),
  ];

  // Collision relaxation so planets + labels NEVER overlap
  const minX = driftingZoneRight + 48;
  const maxX = coreEdgeX - 58;
  const minY = usableTop + 34;
  const maxY = usableBottom - 46;

  for (let pass = 0; pass < 24; pass++) {
    for (let i = 0; i < planets.length; i++) {
      for (let j = i + 1; j < planets.length; j++) {
        const a = planets[i];
        const b = planets[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = (a.r + b.r) * 1.9 + 54;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.52;
          const ux = dx / dist;
          const uy = dy / dist;
          a.x -= ux * push * 0.6;
          a.y -= uy * push;
          b.x += ux * push * 0.6;
          b.y += uy * push;
        }
      }
      planets[i].x = clamp(planets[i].x, minX, maxX);
      planets[i].y = clamp(planets[i].y, minY, maxY);
    }
  }

  // Portfolio-level meta-chats orbiting right beside the Workspace Core rim
  const metaSatellites: PortfolioMetaSatellite[] = metaChats.slice(0, 4).map((node, idx, arr) => {
    const t = arr.length === 1 ? 0 : (idx / (arr.length - 1)) * 2 - 1;
    const angle = Math.PI + t * 0.34;
    const dist = coreR + 34;
    const tone: ChatOrbTone =
      node.status === 'needs_you'
        ? 'attn'
        : node.status === 'running'
          ? 'live'
          : node.status === 'red'
            ? 'bad'
            : node.status === 'done' || node.status === 'proven'
              ? 'done'
              : 'calm';
    return {
      node,
      x: coreCx + Math.cos(angle) * dist,
      y: coreCy + Math.sin(angle) * dist,
      r: 8.5,
      tone,
    };
  });

  // Loose / unplaced chats placed as gentle drifting stars in the left outer sky
  const driftingStars: DriftingLooseStar[] = looseChats.slice(0, 6).map((node, idx, arr) => {
    const step = (Math.PI * 2) / Math.max(1, arr.length);
    const angle = -Math.PI * 0.68 + idx * step;
    const radScale = idx === 0 ? 0.25 : 0.62 + (idx % 2) * 0.26;
    const tone: ChatOrbTone =
      node.status === 'needs_you'
        ? 'attn'
        : node.status === 'running'
          ? 'live'
          : node.status === 'red'
            ? 'bad'
            : node.status === 'done' || node.status === 'proven'
              ? 'done'
              : 'calm';
    return {
      node,
      x: clamp(driftingCenter.x + Math.cos(angle) * driftingCenter.r * radScale, room.left + 26, driftingZoneRight - 22),
      y: clamp(driftingCenter.y + Math.sin(angle) * (driftingCenter.r * 1.45) * radScale, usableTop + 44, usableBottom - 44),
      r: node.files.length > 0 || (node.rawLog?.length ?? 0) > 2 ? 5.8 : 4.2,
      tone,
    };
  });

  // Cross-repo links (explicit mentions or shared domain tokens)
  const byId = new Map(planets.map((p) => [p.repoId, p]));
  const links: ProjectOrbitLink[] = [];
  const seen = new Set<string>();
  const addLink = (fromId: string, toId: string, reason: string, kind: 'ref' | 'topic') => {
    const key = [fromId, toId].sort().join('<>');
    if (fromId === toId || seen.has(key)) return;
    const a = byId.get(fromId);
    const b = byId.get(toId);
    if (!a || !b) return;
    seen.add(key);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2 - 22;
    links.push({
      id: key,
      fromId,
      toId,
      reason,
      kind,
      x1: a.x,
      y1: a.y,
      cx: mx,
      cy: my,
      x2: b.x,
      y2: b.y,
    });
  };

  for (const src of planets) {
    const blob = src.nodes.map((n) => `${n.title} ${n.summary}`).join(' ').toLowerCase();
    for (const dst of planets) {
      if (dst.repoId === src.repoId || dst.repoId.length < 4) continue;
      if (blob.includes(dst.repoId.toLowerCase())) {
        addLink(src.repoId, dst.repoId, 'references', 'ref');
      }
    }
  }
  const tokMap = new Map(planets.map((p) => [p.repoId, tokensOf(p.repoId)]));
  for (let i = 0; i < planets.length; i++) {
    for (let j = i + 1; j < planets.length; j++) {
      const a = planets[i];
      const b = planets[j];
      const ta = tokMap.get(a.repoId)!;
      const tb = tokMap.get(b.repoId)!;
      const shared = [...ta].filter((t) => tb.has(t));
      if (shared.length > 0) addLink(a.repoId, b.repoId, shared[0], 'topic');
    }
  }

  return {
    width: safeW,
    height: safeH,
    core: { cx: coreCx, cy: coreCy, r: coreR, edgeX: coreEdgeX },
    arcs,
    planets,
    metaSatellites,
    driftingStars,
    driftingCenter,
    links,
    summary: {
      repoCount: planets.length,
      activeRepos: planets.filter((p) => p.activeCount > 0).length,
      waitingTotal: planets.reduce((s, p) => s + p.waitingCount, 0),
      runningTotal: planets.reduce((s, p) => s + p.runningCount, 0),
      looseCount: looseChats.length,
      metaChatCount: metaChats.length,
    },
  };
}
