import { memo, useId, useMemo } from 'react';

/**
 * Shared cosmic SVG gradients & subtle deterministic starfield used by both
 * `ChatOrbitView` (project chats on orbits) and `InboxConstellation` (Inbox starry sky)
 * so every screen speaks the exact same visual language.
 */
export const CosmicDefs = memo(function CosmicDefs() {
  return (
    <defs>
      {/* Rich velvety sienna-terracotta Core Sun matching the cosmic mockup */}
      <radialGradient id="cos-sun" cx=".68" cy=".5" r=".66">
        <stop offset="0" stopColor="var(--orb-sun-core, #7A3823)" />
        <stop offset=".58" stopColor="var(--orb-sun-mid, #B45C3E)" />
        <stop offset=".90" stopColor="var(--orb-sun-rim, #D97E5E)" />
        <stop offset="1" stopColor="var(--orb-sun-edge, #EFA587)" />
      </radialGradient>

      {/* Soft ambient nebula washes */}
      <radialGradient id="cos-nebula-warm" cx=".26" cy=".32" r=".56">
        <stop offset="0" stopColor="var(--accent)" stopOpacity=".09" />
        <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="cos-nebula-cool" cx=".74" cy=".64" r=".52">
        <stop offset="0" stopColor="#6E88AA" stopOpacity=".08" />
        <stop offset="1" stopColor="#6E88AA" stopOpacity="0" />
      </radialGradient>

      {/* Atmospheric halos */}
      <radialGradient id="cos-halo-warm">
        <stop offset="0" stopColor="#F5BFA8" stopOpacity=".54" />
        <stop offset=".48" stopColor="var(--accent)" stopOpacity=".20" />
        <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="cos-halo-live">
        <stop offset="0" stopColor="var(--cos-halo-live-0, #FFFFFF)" stopOpacity=".58" />
        <stop offset=".44" stopColor="var(--cos-halo-live-1, #D7E6FF)" stopOpacity=".20" />
        <stop offset="1" stopColor="var(--cos-halo-live-0, #FFFFFF)" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="cos-halo-bad">
        <stop offset="0" stopColor="#FFB8B2" stopOpacity=".56" />
        <stop offset=".5" stopColor="#E06C65" stopOpacity=".18" />
        <stop offset="1" stopColor="#E06C65" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="cos-halo-done">
        <stop offset="0" stopColor="#B8E8CE" stopOpacity=".46" />
        <stop offset=".5" stopColor="#5E9F80" stopOpacity=".15" />
        <stop offset="1" stopColor="#5E9F80" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="cos-halo-calm">
        <stop offset="0" stopColor="var(--cos-halo-calm-0, #F5F5F2)" stopOpacity=".34" />
        <stop offset=".5" stopColor="var(--cos-halo-calm-1, #B8B7AE)" stopOpacity=".09" />
        <stop offset="1" stopColor="var(--cos-halo-calm-1, #B8B7AE)" stopOpacity="0" />
      </radialGradient>

      {/* Shaded 3D sphere gradients */}
      <radialGradient id="cos-sphere-warm" cx=".30" cy=".36" r=".84">
        <stop offset="0" stopColor="#F5C3AD" />
        <stop offset=".42" stopColor="#D97757" />
        <stop offset="1" stopColor="#682E1D" />
      </radialGradient>
      <radialGradient id="cos-sphere-live" cx=".30" cy=".36" r=".84">
        <stop offset="0" stopColor="var(--cos-sphere-live-0, #FFFFFF)" />
        <stop offset=".46" stopColor="var(--cos-sphere-live-1, #D5D4CC)" />
        <stop offset="1" stopColor="var(--cos-sphere-live-2, #56554E)" />
      </radialGradient>
      <radialGradient id="cos-sphere-bad" cx=".30" cy=".36" r=".84">
        <stop offset="0" stopColor="#FFBCB6" />
        <stop offset=".46" stopColor="#E06C65" />
        <stop offset="1" stopColor="#5B211E" />
      </radialGradient>
      <radialGradient id="cos-sphere-done" cx=".30" cy=".36" r=".84">
        <stop offset="0" stopColor="#BCE5CF" />
        <stop offset=".45" stopColor="#5E9F80" />
        <stop offset="1" stopColor="#1F3A2D" />
      </radialGradient>
      <radialGradient id="cos-sphere-calm" cx=".30" cy=".36" r=".84">
        <stop offset="0" stopColor="var(--cos-sphere-calm-0, #9A9991)" />
        <stop offset=".52" stopColor="var(--cos-sphere-calm-1, #57564F)" />
        <stop offset="1" stopColor="var(--cos-sphere-calm-2, #262622)" />
      </radialGradient>
    </defs>
  );
});

/** Deterministic twinkling starfield seeded once per canvas seed. */
export const CosmicStarfield = memo(function CosmicStarfield({
  width,
  height,
  count = 150,
  seed = 7331,
  twinkle = true,
}: {
  width: number;
  height: number;
  count?: number;
  seed?: number;
  twinkle?: boolean;
}) {
  const stars = useMemo(() => {
    let s = seed >>> 0 || 1;
    const rnd = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 0xffffffff;
    };
    return Array.from({ length: count }, (_, i) => ({
      x: rnd(),
      y: rnd(),
      r: rnd() > 0.92 ? 1.3 : rnd() > 0.62 ? 0.9 : 0.55,
      a: 0.08 + rnd() * 0.30,
      tw: twinkle && i % 6 === 0,
      delay: `${(rnd() * 4.4).toFixed(2)}s`,
    }));
  }, [count, seed, twinkle]);

  const uid = useId().replace(/:/g, '');
  const warmId = `cos-nebula-warm-${uid}`;
  const coolId = `cos-nebula-cool-${uid}`;

  return (
    <g aria-hidden="true">
      <defs>
        <radialGradient id={warmId} cx=".26" cy=".32" r=".56">
          <stop offset="0" stopColor="var(--accent)" stopOpacity=".09" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={coolId} cx=".74" cy=".64" r=".52">
          <stop offset="0" stopColor="#6E88AA" stopOpacity=".08" />
          <stop offset="1" stopColor="#6E88AA" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width={width} height={height} fill={`url(#${warmId})`} />
      <rect width={width} height={height} fill={`url(#${coolId})`} />
      <g className="sky-dust">
        {stars.map((st, idx) => (
          <circle
            key={idx}
            cx={st.x * width}
            cy={st.y * height}
            r={st.r}
            fillOpacity={st.a}
            className={st.tw ? 'sky-twinkle' : undefined}
            style={st.tw ? { animationDelay: st.delay } : undefined}
          />
        ))}
      </g>
    </g>
  );
});

/** Pointy-top mini hexagon SVG path for tiny file/artifact indicators. */
export const miniHexPath = (x: number, y: number, r: number): string =>
  `M${Array.from({ length: 6 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 3;
    return `${(x + r * Math.cos(a)).toFixed(1)} ${(y + r * Math.sin(a)).toFixed(1)}`;
  }).join('L')}Z`;

export const truncateLabel = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
