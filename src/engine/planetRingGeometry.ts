/**
 * Pure geometry for editorial, illustration-style tilted Saturn rings that wrap AROUND
 * a planet sphere (back hemisphere arcs rendered BEHIND the sphere, front hemisphere arcs
 * rendered IN FRONT of the sphere), segmented cleanly by agent loop steps (`do`/`check`/`fix`/`prove`).
 */

export type RingStepState = 'ok' | 'bad' | 'now' | 'attn';

export interface RingSegmentGeometry {
  index: number;
  state: RingStepState;
  /** Back-half arc(s) behind the planet sphere (parametric angle in [π, 2π]). */
  backPath: string | null;
  /** Front-half arc(s) passing in front of the planet sphere (parametric angle in [0, π]). */
  frontPath: string | null;
  /** Optional leading dot for active/running segment. */
  leadingDot: { x: number; y: number; inFront: boolean } | null;
}

export interface PlanetWrapRingGeometry {
  rx: number;
  ry: number;
  tiltDeg: number;
  /** Full subtle track paths split by depth so even the track wraps naturally around the sphere. */
  backTrackPath: string;
  frontTrackPath: string;
  /** Optional whisper-thin outer dashed elliptical halo for multi-round chats (`round > 1`). */
  outerHalo: {
    rx: number;
    ry: number;
    backPath: string;
    frontPath: string;
    badgeX: number;
    badgeY: number;
  } | null;
  segments: RingSegmentGeometry[];
  /** Outer bounding radius horizontal/vertical for collision & badge placement. */
  outerExtentX: number;
  outerExtentY: number;
}

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/** Evaluates a point on a tilted ellipse centered at (0, 0). */
export function ellipsePoint(rx: number, ry: number, angleRad: number, tiltDeg: number): { x: number; y: number } {
  const cosT = Math.cos(tiltDeg * DEG);
  const sinT = Math.sin(tiltDeg * DEG);
  const ex = rx * Math.cos(angleRad);
  const ey = ry * Math.sin(angleRad);
  return {
    x: ex * cosT - ey * sinT,
    y: ex * sinT + ey * cosT,
  };
}

/**
 * Builds a clean SVG elliptical arc path from `startRad` to `endRad` (counter-clockwise in SVG screen coords,
 * where `0..π` is the lower/front sweep and `π..2π` is the upper/back sweep) in tilted coordinates.
 */
export function tiltedEllipseArcPath(
  rx: number,
  ry: number,
  startRad: number,
  endRad: number,
  tiltDeg: number
): string | null {
  const span = endRad - startRad;
  if (span <= 0.015) return null;
  const p1 = ellipsePoint(rx, ry, startRad, tiltDeg);
  const p2 = ellipsePoint(rx, ry, endRad, tiltDeg);
  const largeArc = span > Math.PI ? 1 : 0;
  return `M${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A${rx.toFixed(2)} ${ry.toFixed(2)} ${tiltDeg.toFixed(1)} ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

/** Intersects interval `[a, b]` (normalized within `[0, 4π]`) against `[lo, hi]` across periodic wraps. */
function clipInterval(a: number, b: number, lo: number, hi: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let shift = -TAU; shift <= TAU; shift += TAU) {
    const s = Math.max(a, lo + shift);
    const e = Math.min(b, hi + shift);
    if (e - s > 0.02) {
      out.push([s, e]);
    }
  }
  return out;
}

function joinArcs(rx: number, ry: number, intervals: Array<[number, number]>, tiltDeg: number): string | null {
  const parts: string[] = [];
  for (const [s, e] of intervals) {
    const d = tiltedEllipseArcPath(rx, ry, s, e, tiltDeg);
    if (d) parts.push(d);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Computes an editorial Saturn-wrap segmented ring around a planet of radius `r`.
 * - Single clean elliptical ring (`rx = r * 1.88`, `ry = r * 0.56`, tilted `-18°`)
 * - Back half (`π..2π`) sits behind the planet; front half (`0..π`) wraps in front of it!
 * - Segments separated by crisp ~3px visual gaps with rounded caps.
 * - Multi-round chats (`round > 1`) add ONE whisper-thin outer dashed halo (`rx * 1.18`, `ry * 1.18`).
 */
export function buildPlanetWrapRing(
  r: number,
  steps: readonly ('ok' | 'bad' | 'now')[],
  opts: {
    round?: number;
    needsYou?: boolean;
    tiltDeg?: number;
    /** Optional running phase offset in radians (0..2π) for gentle leading-dot travel. */
    phaseRad?: number;
  } = {}
): PlanetWrapRingGeometry {
  const tiltDeg = opts.tiltDeg ?? -18;
  const rx = Math.max(r + 11, r * 1.86);
  const ry = Math.max(r * 0.42, rx * 0.31);
  const round = opts.round ?? 1;

  // Approximate perimeter for ~3.5px visual gaps between segments
  const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const normalizedSteps: RingStepState[] =
    steps.length > 0
      ? steps.map((s, idx) => (opts.needsYou && idx === steps.length - 1 ? 'attn' : s))
      : [opts.needsYou ? 'attn' : 'ok'];

  const count = normalizedSteps.length;
  // Crisp ~3.5px gap converted to radians (only when 2+ segments, or tiny breathing notch for 1 running arc)
  const gapPx = count > 1 ? 4.2 : 0;
  const gapRad = Math.min(0.28, (gapPx / Math.max(40, perimeter)) * TAU);
  const segSpan = TAU / count;
  // Start slightly on the front-left shoulder so progress sweeps dramatically across the front face first
  const originRad = Math.PI * 0.14;

  const segments: RingSegmentGeometry[] = normalizedSteps.map((state, index) => {
    const rawStart = originRad + index * segSpan + gapRad / 2;
    const rawEnd = originRad + (index + 1) * segSpan - gapRad / 2;
    const effectiveEnd =
      state === 'now'
        ? rawStart + (rawEnd - rawStart) * (count === 1 ? 0.72 : 0.78)
        : rawEnd;

    const frontClips = clipInterval(rawStart, effectiveEnd, 0, Math.PI);
    const backClips = clipInterval(rawStart, effectiveEnd, Math.PI, TAU);

    let leadingDot: RingSegmentGeometry['leadingDot'] = null;
    if (state === 'now') {
      const tipAngle = (((effectiveEnd + (opts.phaseRad ?? 0)) % TAU) + TAU) % TAU;
      const pt = ellipsePoint(rx, ry, tipAngle, tiltDeg);
      leadingDot = { x: pt.x, y: pt.y, inFront: tipAngle >= 0 && tipAngle <= Math.PI };
    }

    return {
      index,
      state,
      backPath: joinArcs(rx, ry, backClips, tiltDeg),
      frontPath: joinArcs(rx, ry, frontClips, tiltDeg),
      leadingDot,
    };
  });

  const backTrackPath = tiltedEllipseArcPath(rx, ry, Math.PI, TAU, tiltDeg) ?? '';
  const frontTrackPath = tiltedEllipseArcPath(rx, ry, 0, Math.PI, tiltDeg) ?? '';

  let outerHalo: PlanetWrapRingGeometry['outerHalo'] = null;
  if (round > 1) {
    const hrx = rx * 1.19;
    const hry = ry * 1.24;
    const badgePt = ellipsePoint(hrx, hry, -Math.PI * 0.14, tiltDeg);
    outerHalo = {
      rx: hrx,
      ry: hry,
      backPath: tiltedEllipseArcPath(hrx, hry, Math.PI, TAU, tiltDeg) ?? '',
      frontPath: tiltedEllipseArcPath(hrx, hry, 0, Math.PI, tiltDeg) ?? '',
      badgeX: badgePt.x,
      badgeY: badgePt.y,
    };
  }

  const cosT = Math.abs(Math.cos(tiltDeg * DEG));
  const sinT = Math.abs(Math.sin(tiltDeg * DEG));
  const maxRx = outerHalo ? outerHalo.rx : rx;
  const maxRy = outerHalo ? outerHalo.ry : ry;
  const outerExtentX = Math.max(r, Math.hypot(maxRx * cosT, maxRy * sinT));
  const outerExtentY = Math.max(r, Math.hypot(maxRx * sinT, maxRy * cosT));

  return {
    rx,
    ry,
    tiltDeg,
    backTrackPath,
    frontTrackPath,
    outerHalo,
    segments,
    outerExtentX,
    outerExtentY,
  };
}
