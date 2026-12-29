import { memo, useMemo } from 'react';
import { layTerritories } from '../engine/territory';
import type { UnifiedGraphLayout } from '../engine/unifiedGraph';

interface MapLandProps {
  layout: UnifiedGraphLayout;
  /** Areas the user points at or has open. */
  litIds?: readonly (string | null)[];
}

/** The land under a repo's areas, for an <svg>. How brightly it is drawn says how much goes on there. */
export const MapLand = memo(function MapLand({ layout, litIds = [] }: MapLandProps) {
  const land = useMemo(
    () =>
      layTerritories([
        ...layout.regions.map(({ domain, x, y, width, height }) => ({ id: domain.id, x, y, width, height })),
        ...(layout.loosePast ? [{ ...layout.loosePast, id: '' }] : []),
      ]),
    [layout.regions, layout.loosePast]
  );
  // Lit land last: a neighbour drawn after it would cover their common border
  const isLit = (id: string) => id !== '' && litIds.includes(id);
  return [...land.filter((t) => !isLit(t.id)), ...land.filter((t) => isLit(t.id))].map((t) => {
    const region = layout.regionById[t.id];
    const held = region?.needsYouCount
      ? 'asks'
      : region?.workNodeIds.length
        ? 'busy'
        : region && !region.isExpanded
          ? 'quiet'
          : 'known';
    return (
      <g key={t.id} data-held={held} data-lit={isLit(t.id) ? '' : undefined}>
        {t.tones.map((d, i) => (
          <path key={i} d={d} className={`tone-${i}`} />
        ))}
        <path d={t.border} className="coast" />
      </g>
    );
  });
});
