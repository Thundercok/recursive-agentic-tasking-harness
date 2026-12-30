import { memo, useMemo, useState } from 'react';
import type { RepoGraphPayload } from '../engine/hexMap';
import { litTiles, sunMap, sunNames, type Rect, type Sun } from '../engine/sunMap';

export interface SunFilesProps {
  graph: RepoGraphPayload | null;
  sun: Sun;
  /** The whole picture, the part of it where files may lie, and what is written on the sun. */
  view: Rect;
  use: Rect;
  words: Rect;
  /** The files that light up. */
  files: readonly string[];
  /** Whether somebody works on them now, or points at their chat. */
  bright: boolean;
  onOpenFile?: (path: string) => void;
  onOpenPart?: (partId: string) => void;
}

const path = (corners: ReadonlyArray<[number, number]>) => `M${corners.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;

/** The project's files on its sun (engine/sunMap.ts). */
export const SunFiles = memo(function SunFiles({
  graph,
  sun,
  view,
  use,
  words,
  files,
  bright,
  onOpenFile,
  onOpenPart,
}: SunFilesProps) {
  const [pointed, setPointed] = useState<number | null>(null);
  const map = useMemo(() => sunMap(graph, sun, view, use, words), [graph, sun, use, view, words]);
  const lit = useMemo(() => litTiles(map, files), [files, map]);
  const names = useMemo(() => {
    const own = map.parts.flatMap((p, k) => (p.tiles.some((i) => lit.has(i)) ? [k] : []));
    return sunNames(map, new Set(lit.keys()), pointed === null || own.includes(pointed) ? own : [...own, pointed], sun, use, words);
  }, [lit, map, pointed, sun, use, words]);
  if (map.parts.length === 0) return null;

  return (
    <g data-testid="sun-files" className={`sun-files${bright ? ' is-bright' : ''}`}>
      <g aria-hidden="true">
        {map.tiles.map((t, i) => (t.part < 0 ? <path key={i} d={path(t.corners)} className="sun-tile" fillOpacity={(0.085 * t.clear).toFixed(3)} /> : null))}
      </g>
      {bright && lit.size > 0 && (
        <g aria-hidden="true" className="sun-files-glow">
          {[...lit.keys()].map((i) => (
            <path key={`outer-${i}`} d={path(map.tiles[i].corners)} fill="none" stroke="#FFE3D2" strokeWidth={10} strokeOpacity={0.14} strokeLinejoin="round" />
          ))}
          {[...lit.keys()].map((i) => (
            <path key={`mid-${i}`} d={path(map.tiles[i].corners)} fill="#FFE3D2" fillOpacity={0.22} stroke="#FFE3D2" strokeWidth={4} strokeOpacity={0.32} strokeLinejoin="round" />
          ))}
        </g>
      )}
      {map.parts.map((p, k) => {
        const own = p.tiles.filter((i) => lit.has(i)).length;
        return (
          <g
            key={p.id || 'root'}
            role="button"
            tabIndex={0}
            data-testid={`sun-part-${p.id || 'root'}`}
            aria-label={`${p.label}, ${p.fileCount} files${own > 0 ? `, ${own} lit` : ''}. Open in Files`}
            className="sun-part"
            onPointerEnter={() => setPointed(k)}
            onPointerLeave={() => setPointed((cur) => (cur === k ? null : cur))}
            onFocus={() => setPointed(k)}
            onBlur={() => setPointed((cur) => (cur === k ? null : cur))}
            onClick={(e) => {
              const file = lit.get(Number((e.target as Element).getAttribute('data-tile') ?? NaN));
              if (file && onOpenFile) onOpenFile(file);
              else onOpenPart?.(p.id);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              onOpenPart?.(p.id);
            }}
          >
            {p.tiles.map((i) => {
              const file = lit.get(i);
              return (
                <path key={i} data-tile={i} d={path(map.tiles[i].corners)} className={`sun-tile${file ? ' is-lit' : ''}`} fillOpacity={file ? undefined : (0.085 * map.tiles[i].clear).toFixed(3)}>
                  <title>{file ?? `${p.label} · ${p.fileCount} files`}</title>
                </path>
              );
            })}
          </g>
        );
      })}
      {names.map((n) => (
        <text key={n.part} x={n.x.toFixed(1)} y={n.y.toFixed(1)} className="sun-part-name">
          {n.label}
        </text>
      ))}
    </g>
  );
});
