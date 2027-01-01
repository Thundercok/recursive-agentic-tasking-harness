import type { ChatOrbTone, ChatPlanet } from '../engine/chatOrbitLayout';
import { buildOrbitMoons } from '../engine/planetOrbitMoons';

const MOON_FILL: Record<string, string> = {
  ok: 'var(--ok)',
  bad: 'var(--danger)',
  now: 'var(--ink)',
  attn: 'var(--accent)',
  live: 'var(--ink)',
  done: 'var(--ok)',
  calm: 'var(--muted)',
};

export function PlanetOrbitMoons({
  planet,
  layer,
  workers,
}: {
  planet: Pick<ChatPlanet, 'r' | 'loop' | 'tone'>;
  layer: 'back' | 'front';
  workers: ReadonlyArray<{ tone: ChatOrbTone }>;
}) {
  const geo = buildOrbitMoons(planet.r, planet.loop, {
    needsYou: planet.tone === 'attn',
    workers,
  });

  if (layer === 'back') {
    return (
      <g aria-hidden="true" className="orbit-moons">
        <circle r={geo.orbitR} className="orbit-moon-orbit" />
        {workers.length > 0 && <circle r={geo.workerOrbitR} className="orbit-moon-orbit is-worker" />}
      </g>
    );
  }

  return (
    <g aria-hidden="true" className="orbit-moons">
      {geo.moons.map((moon, i) => (
        <g key={`${moon.kind}-${i}`}>
          {moon.kind === 'worker' && (
            <circle cx={moon.x} cy={moon.y} r={moon.r + 2.1} fill={MOON_FILL[moon.state]} opacity={0.16} />
          )}
          <circle
            cx={moon.x}
            cy={moon.y}
            r={moon.r}
            fill={MOON_FILL[moon.state]}
            className={
              moon.state === 'now' || moon.state === 'attn' || moon.state === 'live'
                ? 'orbit-leading-dot'
                : undefined
            }
          />
        </g>
      ))}
    </g>
  );
}
