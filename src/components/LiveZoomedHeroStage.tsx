import { useId, useMemo } from 'react';
import type { ChatOrbTone } from '../engine/chatOrbitLayout';
import { loopOf } from '../engine/hexMap';
import { buildPlanetWrapRing, type RingStepState } from '../engine/planetRingGeometry';
import type { WorkNode } from '../engine/workGraph';
import { CosmicDefs, miniHexPath } from './CosmicDefs';

export type LiveZoomedHeroVariant = 'chat' | 'inbox' | 'project' | 'territory' | 'file';

export interface LiveZoomedHeroStageProps {
  variant: LiveZoomedHeroVariant;
  tone?: ChatOrbTone;
  status?: WorkNode['status'];
  loopPath?: WorkNode['loopPath'];
  /** Optional file count / orbiting mini-hex artifacts count for inbox/chat heroes. */
  artifactCount?: number;
  /** Optional waiting count badge for project planet hero. */
  waitingCount?: number;
  /** Optional connection count for territory/file hex hero. */
  linkCount?: number;
  /** Optional compact eyebrow tag anchored cleanly inside the stage corner. */
  stageTag?: string;
}

const RING_STROKE: Record<RingStepState, string> = {
  ok: '#6FB592',
  bad: '#E06C65',
  now: 'var(--ink)',
  attn: '#D97757',
};

const TONE_PALETTE: Record<ChatOrbTone, { hi: string; mid: string; lo: string; halo: string }> = {
  live: { hi: '#FFFFFF', mid: '#F4F1EA', lo: '#7F8491', halo: 'url(#cos-halo-live)' },
  attn: { hi: '#F8BC9F', mid: '#D97757', lo: '#5B2B1C', halo: 'url(#cos-halo-warm)' },
  bad: { hi: '#F5B5B0', mid: '#E06C65', lo: '#5C221E', halo: 'url(#cos-halo-bad)' },
  done: { hi: '#B4E3C9', mid: '#6FB592', lo: '#244A39', halo: 'url(#cos-halo-done)' },
  calm: { hi: '#CBD2DF', mid: '#8C95A6', lo: '#2D323D', halo: 'url(#cos-halo-calm)' },
};

const HERO_STARS = [
  { x: 24, y: 18, r: 0.9, o: 0.48 },
  { x: 58, y: 42, r: 0.65, o: 0.34 },
  { x: 84, y: 20, r: 1.05, o: 0.56 },
  { x: 36, y: 86, r: 0.75, o: 0.38 },
  { x: 108, y: 98, r: 0.85, o: 0.42 },
  { x: 212, y: 24, r: 0.8, o: 0.44 },
  { x: 256, y: 36, r: 1.0, o: 0.52 },
  { x: 288, y: 20, r: 0.7, o: 0.36 },
  { x: 238, y: 92, r: 0.75, o: 0.4 },
  { x: 294, y: 84, r: 0.95, o: 0.46 },
  { x: 146, y: 14, r: 0.65, o: 0.32 },
  { x: 178, y: 106, r: 0.7, o: 0.36 },
];

/**
 * Universal Live Zoomed Planet / Star / Hex Hero Stage.
 * Fuses seamlessly directly ABOVE the inspector/Field Note panel so clicking any celestial
 * body feels like zooming cleanly into that living world rather than shrinking it to a tiny icon.
 */
export function LiveZoomedHeroStage({
  variant,
  tone = 'calm',
  status = 'done',
  loopPath,
  artifactCount = 0,
  waitingCount = 0,
  linkCount = 0,
  stageTag,
}: LiveZoomedHeroStageProps) {
  const uid = useId().replace(/:/g, '');
  const palette = TONE_PALETTE[tone];
  const { loop, round } = useMemo(() => loopOf(loopPath ?? [], status), [loopPath, status]);
  const isLive = tone === 'live';
  const isAttn = tone === 'attn';

  const wrapRing = useMemo(
    () =>
      buildPlanetWrapRing(30, loop, {
        round,
        needsYou: isAttn,
        tiltDeg: -19,
      }),
    [loop, round, isAttn]
  );

  const projectWrapRing = useMemo(
    () =>
      buildPlanetWrapRing(30, ['ok', 'ok', waitingCount > 0 ? 'now' : 'ok', 'ok'], {
        round: 1,
        needsYou: waitingCount > 0,
        tiltDeg: -17,
      }),
    [waitingCount]
  );

  const hexOrbitalNodes = useMemo(() => {
    const count = Math.max(2, Math.min(5, artifactCount || 3));
    return Array.from({ length: count }, (_, idx) => {
      const a = -0.68 + (idx / Math.max(1, count - 1)) * 1.36 + (idx % 2 === 0 ? 0 : Math.PI);
      return {
        x: 160 + Math.cos(a) * 68,
        y: 62 + Math.sin(a) * 32,
        r: idx === 0 ? 7.2 : 5.8,
      };
    });
  }, [artifactCount]);

  return (
    <div
      data-testid={`live-zoomed-hero-${variant}`}
      className="relative h-[124px] w-full shrink-0 overflow-hidden border-b border-[var(--border)]/75 bg-[var(--bg-subtle)]/45"
    >
      <svg
        viewBox="0 0 320 124"
        className="h-full w-full block"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <CosmicDefs />
        <defs>
          <radialGradient id={`hero-sun-wash-${uid}`} cx="96%" cy="48%" r="72%">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
            <stop offset="48%" stopColor="var(--accent)" stopOpacity="0.06" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`hero-planet-lit-${uid}`} cx="74%" cy="32%" r="74%" fx="78%" fy="28%">
            <stop offset="0%" stopColor={palette.hi} />
            <stop offset="52%" stopColor={palette.mid} />
            <stop offset="100%" stopColor={palette.lo} />
          </radialGradient>
          <radialGradient id={`hero-hex-glow-${uid}`} cx="50%" cy="50%" r="55%">
            <stop offset="0%" stopColor="#D97757" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#D97757" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Subtle directional Core Sun wash from the right */}
        <rect x={0} y={0} width={320} height={124} fill={`url(#hero-sun-wash-${uid})`} />

        {/* Quiet cosmic starfield */}
        {HERO_STARS.map((s, idx) => (
          <circle
            key={idx}
            cx={s.x}
            cy={s.y}
            r={s.r}
            fill="var(--ink)"
            opacity={s.o}
          />
        ))}

        {/* Subtle orbital guide arc passing behind the focused body */}
        <ellipse
          cx={318}
          cy={62}
          rx={164}
          ry={148}
          fill="none"
          stroke="var(--border)"
          strokeOpacity={0.55}
          strokeDasharray="2 6"
        />

        {/* VARIANT 1: CHAT PLANET (full 3D directional lighting + live back/front Saturn ring) */}
        {variant === 'chat' && (
          <g transform="translate(160 62)">
            <circle
              r={58}
              fill={palette.halo}
              opacity={0.78}
              className={isLive ? 'orbit-pulse' : undefined}
            />
            {/* Back hemisphere of tilted Saturn wrap ring */}
            {wrapRing.outerHalo && (
              <path
                d={wrapRing.outerHalo.backPath}
                className="orbit-wrap-multi-halo"
                opacity={0.48}
              />
            )}
            <path d={wrapRing.backTrackPath} className="orbit-wrap-track is-back" />
            {wrapRing.segments.map(
              (seg) =>
                seg.backPath && (
                  <path
                    key={`hb-${seg.index}`}
                    d={seg.backPath}
                    fill="none"
                    stroke={RING_STROKE[seg.state]}
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    strokeOpacity={0.68}
                    className={seg.state === 'attn' ? 'orbit-ring-attn-pulse' : undefined}
                  />
                )
            )}
            {/* 3D planet sphere lit toward the right-side Core Sun */}
            <circle r={30} fill={`url(#hero-planet-lit-${uid})`} />
            {/* Subtle terminator crescent shadow on left limb */}
            <circle
              r={30}
              fill="none"
              stroke="var(--ink)"
              strokeOpacity={0.14}
              strokeWidth={1}
            />
            {/* Front hemisphere crossing in front of sphere */}
            <path d={wrapRing.frontTrackPath} className="orbit-wrap-track" />
            {wrapRing.segments.map(
              (seg) =>
                seg.frontPath && (
                  <path
                    key={`hf-${seg.index}`}
                    d={seg.frontPath}
                    fill="none"
                    stroke={RING_STROKE[seg.state]}
                    strokeWidth={2.6}
                    strokeLinecap="round"
                    className={seg.state === 'attn' ? 'orbit-ring-attn-pulse' : undefined}
                  />
                )
            )}
            {wrapRing.outerHalo && (
              <path
                d={wrapRing.outerHalo.frontPath}
                className="orbit-wrap-multi-halo"
                opacity={0.72}
              />
            )}
            {wrapRing.segments.map(
              (seg) =>
                seg.leadingDot && (
                  <g key={`hd-${seg.index}`}>
                    <circle
                      cx={seg.leadingDot.x}
                      cy={seg.leadingDot.y}
                      r={6.5}
                      fill="var(--ink)"
                      fillOpacity={0.24}
                    />
                    <circle
                      cx={seg.leadingDot.x}
                      cy={seg.leadingDot.y}
                      r={3.2}
                      fill="var(--ink)"
                      className="orbit-leading-dot"
                    />
                  </g>
                )
            )}
            {wrapRing.outerHalo && round > 1 && (
              <g transform={`translate(${wrapRing.outerHalo.badgeX.toFixed(1)} ${wrapRing.outerHalo.badgeY.toFixed(1)})`}>
                <rect x={-11} y={-7} width={22} height={14} rx={7} className="orbit-round-pill" />
                <text y={3.4} className="orbit-round-pill-text">
                  {`r${round}`}
                </text>
              </g>
            )}
          </g>
        )}

        {/* VARIANT 2: INBOX CONSTELLATION STAR + CONNECTED MINI-HEX ARTIFACTS */}
        {variant === 'inbox' && (
          <g>
            {hexOrbitalNodes.map((n, idx) => (
              <g key={idx}>
                <line
                  x1={160}
                  y1={62}
                  x2={n.x}
                  y2={n.y}
                  stroke="var(--accent)"
                  strokeOpacity={0.42}
                  strokeWidth={1}
                  strokeDasharray="2 3"
                />
                <path
                  d={miniHexPath(n.x, n.y, n.r)}
                  fill="var(--accent-subtle)"
                  stroke="var(--accent)"
                  strokeOpacity={0.85}
                  strokeWidth={1.1}
                />
              </g>
            ))}
            <g transform="translate(160 62)">
              <circle r={48} fill={palette.halo} opacity={0.8} className={isLive ? 'orbit-pulse' : undefined} />
              <line x1={-34} y1={0} x2={34} y2={0} stroke="var(--ink)" strokeOpacity={0.55} strokeWidth={1.1} />
              <line x1={0} y1={-34} x2={0} y2={34} stroke="var(--ink)" strokeOpacity={0.55} strokeWidth={1.1} />
              <line x1={-16} y1={-16} x2={16} y2={16} stroke="var(--accent)" strokeOpacity={0.45} strokeWidth={0.9} />
              <line x1={16} y1={-16} x2={-16} y2={16} stroke="var(--accent)" strokeOpacity={0.45} strokeWidth={0.9} />
              <circle r={15} fill={`url(#hero-planet-lit-${uid})`} />
            </g>
          </g>
        )}

        {/* VARIANT 3: PROJECT REPO PLANET */}
        {variant === 'project' && (
          <g transform="translate(160 62)">
            <circle r={60} fill={palette.halo} opacity={0.74} />
            <path d={projectWrapRing.backTrackPath} className="orbit-wrap-track is-back" />
            {projectWrapRing.segments.map(
              (seg) =>
                seg.backPath && (
                  <path
                    key={`pb-${seg.index}`}
                    d={seg.backPath}
                    fill="none"
                    stroke={RING_STROKE[seg.state]}
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeOpacity={0.55}
                  />
                )
            )}
            <circle r={30} fill={`url(#hero-planet-lit-${uid})`} />
            <path d={projectWrapRing.frontTrackPath} className="orbit-wrap-track" />
            {projectWrapRing.segments.map(
              (seg) =>
                seg.frontPath && (
                  <path
                    key={`pf-${seg.index}`}
                    d={seg.frontPath}
                    fill="none"
                    stroke={RING_STROKE[seg.state]}
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    strokeOpacity={0.82}
                  />
                )
            )}
            {/* Subtle orbiting moon representing active sub-work */}
            <circle cx={-56} cy={-16} r={4.5} fill="url(#cos-sphere-done)" />
            <circle cx={58} cy={14} r={3.6} fill="url(#cos-sphere-warm)" opacity={0.85} />
            {waitingCount > 0 && (
              <g transform="translate(36 -26)">
                <rect x={-12} y={-8} width={24} height={16} rx={8} fill="var(--accent)" />
                <text y={3.4} textAnchor="middle" fill="#181715" fontSize="9" fontWeight="700" fontFamily="var(--font-mono)">
                  {waitingCount}
                </text>
              </g>
            )}
          </g>
        )}

        {/* VARIANT 4 & 5: TERRITORY OR FILE ZOOMED HEX PIECE */}
        {(variant === 'territory' || variant === 'file') && (
          <g transform="translate(160 62)">
            <circle r={60} fill={`url(#hero-hex-glow-${uid})`} />
            {/* Radiating import-link filaments */}
            {[-48, -20, 22, 46].slice(0, Math.max(2, Math.min(4, linkCount || 3))).map((dy, idx) => {
              const dir = idx % 2 === 0 ? -1 : 1;
              return (
                <g key={idx}>
                  <line
                    x1={dir * 32}
                    y1={dy * 0.25}
                    x2={dir * 78}
                    y2={dy * 0.65}
                    stroke="var(--accent)"
                    strokeOpacity={0.42}
                    strokeWidth={1.1}
                    strokeDasharray="2 3"
                  />
                  <path
                    d={miniHexPath(dir * 84, dy * 0.68, 7)}
                    fill="var(--bg)"
                    stroke="var(--accent)"
                    strokeOpacity={0.68}
                    strokeWidth={1}
                  />
                </g>
              );
            })}
            {/* Outer warm hex silhouette */}
            <path
              d={miniHexPath(0, 0, 36)}
              fill="var(--accent-subtle)"
              stroke="var(--accent)"
              strokeWidth={1.6}
            />
            {/* Inner interlocking lattice */}
            <path
              d={miniHexPath(0, 0, 21)}
              fill="var(--bg)"
              fillOpacity={0.55}
              stroke="var(--accent)"
              strokeOpacity={0.55}
              strokeWidth={1}
            />
            <circle r={4.5} fill="var(--accent)" />
          </g>
        )}
      </svg>

      {stageTag && (
        <span className="pointer-events-none absolute top-2.5 left-3 font-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--muted)]">
          {stageTag}
        </span>
      )}
    </div>
  );
}
