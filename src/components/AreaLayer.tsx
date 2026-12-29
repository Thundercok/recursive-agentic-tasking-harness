import { memo, useState } from 'react';
import { PAST_ROW_H, type UnifiedDomainRegion, type UnifiedGraphLayout } from '../engine/unifiedGraph';
import { formatShortAge } from '../engine/workGraph';
import { MapLand } from './MapLand';

interface AreaLayerProps {
  layout: UnifiedGraphLayout;
  /** Area open in the side panel. */
  selectedAreaId: string | null;
  /** Area of the step being read; its import lines stay visible. */
  activeAreaId: string | null;
  onSelectArea: (areaId: string) => void;
  /** False while a chat is open: small text behind it reads as a glitch. */
  showPast: boolean;
  /** Past chat open in the side panel. */
  openPastKey: string | null;
  onOpenPast: (key: string) => void;
}

const APP_NAMES = { claude: 'Claude', antigravity: 'Antigravity' } as const;

function workSummary(region: UnifiedDomainRegion): { text: string; tone: string } {
  if (region.needsYouCount > 0) {
    return { text: `${region.needsYouCount} waiting`, tone: 'font-medium text-[var(--accent)]' };
  }
  if (region.redCount > 0) {
    return { text: `${region.redCount} red`, tone: 'font-medium text-[var(--danger)]' };
  }
  const n = region.workNodeIds.length;
  return { text: n === 0 ? '' : `${n} step${n === 1 ? '' : 's'}`, tone: 'text-[var(--muted)]' };
}

/**
 * The repo's areas, drawn behind the work steps on the same canvas.
 * Hover lives here, so moving the pointer never re-renders the workspace.
 */
export const AreaLayer = memo(function AreaLayer({
  layout,
  selectedAreaId,
  activeAreaId,
  onSelectArea,
  showPast,
  openPastKey,
  onOpenPast,
}: AreaLayerProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const focusId = hoveredId ?? selectedAreaId ?? activeAreaId;
  const connected = focusId ? layout.connectedDomainsById[focusId] : undefined;
  const focusEdges = focusId ? layout.domainEdgeIdsByDomainId[focusId] : undefined;
  const { bounds } = layout;

  return (
    <>
      {/* The land under the areas; only the map look shows it */}
      <svg width={1} height={1} className="map-land pointer-events-none absolute top-0 left-0 overflow-visible" aria-hidden="true">
        <MapLand layout={layout} litIds={[selectedAreaId, hoveredId]} />
      </svg>

      {/* Lines first, so they pass behind the areas */}
      <svg
        width={Math.max(1, Math.round(bounds.maxX))}
        height={Math.max(1, Math.round(bounds.maxY))}
        className="pointer-events-none absolute top-0 left-0 overflow-visible"
        aria-hidden="true"
      >
        <defs>
          {(['muted', 'accent'] as const).map((tone) => (
            <marker
              key={tone}
              id={`area-arrow-${tone}`}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 2 L 8.5 5 L 1 8 z" fill={`var(--${tone})`} fillOpacity={tone === 'muted' ? 0.55 : 1} />
            </marker>
          ))}
        </defs>
        {layout.domainEdges.map((edge) => {
          const isFocused = Boolean(focusEdges?.has(edge.id));
          if (focusId ? !isFocused : !edge.isPrimary) return null;
          const outgoing = isFocused && edge.from === focusId;
          return (
            <path
              key={edge.id}
              d={edge.path}
              fill="none"
              stroke={outgoing ? 'var(--accent)' : 'var(--muted)'}
              strokeOpacity={isFocused ? 0.8 : 0.32}
              strokeWidth={isFocused ? 1.6 : 1.1}
              className="area-route"
              markerEnd={`url(#area-arrow-${outgoing ? 'accent' : 'muted'})`}
            />
          );
        })}
      </svg>

      {layout.regions.map((region) => {
        const { domain } = region;
        const isSelected = selectedAreaId === domain.id;
        const isNear = Boolean(connected?.has(domain.id));
        const work = workSummary(region);
        const button = {
          type: 'button' as const,
          'aria-label': `Open area ${domain.label}, ${domain.fileCount} files${work.text ? `, ${work.text}` : ''}`,
          'aria-pressed': isSelected,
          onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
          onPointerEnter: () => setHoveredId(domain.id),
          onPointerLeave: () => setHoveredId((cur) => (cur === domain.id ? null : cur)),
          onClick: (e: React.MouseEvent) => {
            e.stopPropagation();
            onSelectArea(domain.id);
          },
        };
        const place = {
          transform: `translate3d(${region.x}px, ${region.y}px, 0)`,
          width: region.width,
          height: region.height,
        };
        const border = isSelected
          ? 'border-[var(--accent)]'
          : isNear
            ? 'border-[var(--ink-secondary)]/50'
            : 'border-[var(--border)]';

        if (!region.isExpanded) {
          return (
            <button
              key={domain.id}
              {...button}
              data-testid={`area-${domain.id}`}
              style={place}
              className={`area-box pointer-events-auto absolute top-0 left-0 flex items-center justify-between gap-2 rounded-[8px] border bg-[var(--bg)] px-3 text-left hover:border-[var(--ink-secondary)] cursor-pointer ${border}`}
            >
              <span className="area-name truncate text-[12.5px] text-[var(--ink-secondary)]">{domain.label}</span>
              <span className={`shrink-0 font-mono text-[11px] tabular-nums ${work.tone}`}>
                {work.text || domain.fileCount}
              </span>
            </button>
          );
        }

        return (
          <div
            key={domain.id}
            data-testid={`area-${domain.id}`}
            style={place}
            className={`area-box pointer-events-none absolute top-0 left-0 rounded-[12px] border bg-[var(--bg-subtle)] ${border}`}
          >
            <button
              {...button}
              className="pointer-events-auto flex h-[36px] w-full items-center justify-between gap-3 rounded-t-[11px] px-4 text-left hover:bg-[var(--bg-hover)]/60 cursor-pointer"
            >
              <span className="area-name truncate text-[13px] font-medium text-[var(--ink)]">{domain.label}</span>
              <span className={`shrink-0 font-mono text-[11px] tabular-nums ${work.tone}`}>{work.text}</span>
            </button>
          </div>
        );
      })}

      {layout.loosePast && (
        <div
          data-testid="past-no-files"
          style={{
            transform: `translate3d(${layout.loosePast.x}px, ${layout.loosePast.y}px, 0)`,
            width: layout.loosePast.width,
            height: layout.loosePast.height,
          }}
          className="area-box area-name pointer-events-none absolute top-0 left-0 flex items-start rounded-[12px] border border-[var(--border)] bg-[var(--bg-subtle)] px-4 pt-2.5 text-[13px] font-medium text-[var(--ink)]"
        >
          No files on record
        </div>
      )}

      {showPast && layout.pastRows.map(({ key, node, x, y, width }) => (
        <button
          key={key}
          type="button"
          data-testid={`past-${node.id}`}
          title={`${node.title}\n${node.source ? APP_NAMES[node.source] : 'RAT'} · ${formatShortAge(node.updatedMinutesAgo)}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onOpenPast(key);
          }}
          style={{ transform: `translate3d(${x}px, ${y}px, 0)`, width, height: PAST_ROW_H }}
          className={`pointer-events-auto absolute top-0 left-0 flex items-center gap-2 rounded-[5px] px-1.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer ${
            openPastKey === key ? 'bg-[var(--bg-hover)] text-[var(--ink)]' : 'text-[var(--ink-secondary)]'
          }`}
        >
          <span
            data-age={node.updatedMinutesAgo < 1440 ? 'day' : node.updatedMinutesAgo < 10080 ? 'week' : 'old'}
            className={`past-dot h-1.5 w-1.5 shrink-0 rounded-full ${node.status === 'red' ? 'bg-[var(--danger)]' : 'bg-[var(--muted)]'}`}
          />
          <span className="min-w-0 flex-1 truncate">{node.title}</span>
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--muted)]">
            {node.source ? `${APP_NAMES[node.source]} · ` : ''}
            {formatShortAge(node.updatedMinutesAgo)}
          </span>
        </button>
      ))}

      {hoveredId && focusEdges && (
        <svg width={1} height={1} className="pointer-events-none absolute top-0 left-0 overflow-visible" aria-hidden="true">
          {layout.domainEdges
            .filter((edge) => focusEdges.has(edge.id))
            .map((edge) => (
              <text
                key={edge.id}
                x={edge.midX}
                y={edge.midY}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={11}
                fontFamily="var(--font-mono)"
                fill={edge.from === focusId ? 'var(--accent)' : 'var(--ink-secondary)'}
                stroke="var(--bg)"
                strokeWidth={5}
                paintOrder="stroke"
              >
                {edge.weight}
              </text>
            ))}
        </svg>
      )}
    </>
  );
});
